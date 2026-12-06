import { deflateSync as pagiZip } from "node:zlib";
import { mkdirSync as pagiMk, writeFileSync as pagiWr } from "node:fs";

const SS = 2048;
const OUT = 1024;
const buf = new Uint8ClampedArray(SS * SS * 4);

let seed = 20261206;
function rnd(): number {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function rr(a: number, b: number): number { return a + rnd() * (b - a); }

type RGB = [number, number, number];
function px(x: number, y: number, c: RGB, a = 1): void {
  const ix = x | 0, iy = y | 0;
  if (ix < 0 || iy < 0 || ix >= SS || iy >= SS) return;
  const i = (iy * SS + ix) * 4;
  if (a >= 1) { buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2]; buf[i + 3] = 255; return; }
  buf[i] = buf[i] * (1 - a) + c[0] * a;
  buf[i + 1] = buf[i + 1] * (1 - a) + c[1] * a;
  buf[i + 2] = buf[i + 2] * (1 - a) + c[2] * a;
  buf[i + 3] = 255;
}
function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function disc(cx: number, cy: number, r: number, c: RGB, a = 1): void {
  const x0 = Math.max(0, (cx - r) | 0), x1 = Math.min(SS - 1, (cx + r) | 0);
  const y0 = Math.max(0, (cy - r) | 0), y1 = Math.min(SS - 1, (cy + r) | 0);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dx = x - cx, dy = y - cy;
    if (dx * dx + dy * dy <= r * r) px(x, y, c, a);
  }
}
function softDisc(cx: number, cy: number, r: number, c: RGB, aMax: number): void {
  const x0 = Math.max(0, (cx - r) | 0), x1 = Math.min(SS - 1, (cx + r) | 0);
  const y0 = Math.max(0, (cy - r) | 0), y1 = Math.min(SS - 1, (cy + r) | 0);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dx = x - cx, dy = y - cy;
    const d = Math.sqrt(dx * dx + dy * dy) / r;
    if (d < 1) px(x, y, c, aMax * (1 - d) * (1 - d));
  }
}
function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a = 1): void {
  const x0 = Math.max(0, (cx - rx) | 0), x1 = Math.min(SS - 1, (cx + rx) | 0);
  const y0 = Math.max(0, (cy - ry) | 0), y1 = Math.min(SS - 1, (cy + ry) | 0);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dx = (x - cx) / rx, dy = (y - cy) / ry;
    if (dx * dx + dy * dy <= 1) px(x, y, c, a);
  }
}
function grain(cx: number, cy: number, len: number, wid: number, ang: number, c: RGB): void {
  const ca = Math.cos(ang), sa = Math.sin(ang);
  const R = len;
  const x0 = Math.max(0, (cx - R) | 0), x1 = Math.min(SS - 1, (cx + R) | 0);
  const y0 = Math.max(0, (cy - R) | 0), y1 = Math.min(SS - 1, (cy + R) | 0);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dx = x - cx, dy = y - cy;
    const u = (dx * ca + dy * sa) / len, v = (-dx * sa + dy * ca) / wid;
    if (u * u + v * v <= 1) px(x, y, c, 1);
  }
}

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(data: Uint8Array): number {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function encodePng(rgb: Uint8Array, w: number, h: number): Uint8Array {
  const stride = w * 3;
  const raw = new Uint8Array(h * (stride + 1));
  const cand = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const row = rgb.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? rgb.subarray((y - 1) * stride, y * stride) : null;
    let bestF = 0, bestScore = Infinity;
    let best = new Uint8Array(stride);
    for (let f = 0; f < 5; f++) {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const left = i >= 3 ? row[i - 3] : 0;
        const u = up ? up[i] : 0;
        const ul = up && i >= 3 ? up[i - 3] : 0;
        let pred = 0;
        if (f === 1) pred = left; else if (f === 2) pred = u;
        else if (f === 3) pred = (left + u) >> 1; else if (f === 4) pred = paeth(left, u, ul);
        const v = (row[i] - pred) & 0xFF;
        cand[i] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) { bestScore = score; bestF = f; best = cand.slice(); }
    }
    raw[y * (stride + 1)] = bestF;
    raw.set(best, y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h);
  ihdr[8] = 8; ihdr[9] = 2;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = pagiZip(raw, { level: 9 });
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  let total = 0; for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0; for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

const FONT: Record<string, string[]> = {
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  ".": ["00000", "00000", "00000", "01110", "01110", "00000", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};
function drawText(text: string, cx: number, cy: number, scale: number, c: RGB): void {
  const adv = 5 * scale + Math.round(scale * 1.6);
  const w = text.length * adv - Math.round(scale * 1.6);
  let x = cx - w / 2;
  for (const ch of text) {
    const g = FONT[ch] ?? FONT[" "];
    for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
      if (g[row][col] === "1") {
        for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
          px(x + col * scale + dx, cy + row * scale + dy, c, 1);
        }
      }
    }
    x += adv;
  }
}

function scene(): void {
  const top: RGB = [46, 29, 19], bot: RGB = [20, 12, 8];
  for (let y = 0; y < SS; y++) {
    const c = mix(top, bot, y / SS);
    for (let x = 0; x < SS; x++) px(x, y, c, 1);
  }
  for (let p = 1; p < 6; p++) {
    const y = p * 340 + ((p * 37) % 23);
    for (let x = 0; x < SS; x++) { px(x, y, [12, 7, 5], 0.55); px(x, y + 1, [12, 7, 5], 0.35); }
  }
  for (let i = 0; i < 2600; i++) {
    const x = rr(0, SS), y = rr(0, SS);
    px(x, y, rnd() < 0.5 ? [58, 38, 24] : [30, 19, 12], 0.5);
  }
  softDisc(740, 600, 1300, [255, 214, 140], 0.16);

  const PCX = 1024, PCY = 985;
  softDisc(PCX + 40, PCY + 70, 880, [0, 0, 0], 0.5);
  disc(PCX, PCY, 825, [216, 203, 178]);
  disc(PCX, PCY, 795, [238, 228, 208]);
  disc(PCX, PCY, 665, [243, 235, 218]);
  softDisc(PCX - 260, PCY - 280, 560, [255, 252, 244], 0.35);
  softDisc(PCX + 320, PCY + 340, 520, [196, 178, 148], 0.3);
  for (let i = 0; i < 90; i++) {
    const a = rr(0, Math.PI * 2), r = rr(690, 780);
    px(PCX + Math.cos(a) * r, PCY + Math.sin(a) * r, [205, 190, 160], 0.8);
  }

  const RCX = 1024, RCY = 1015, RRX = 655, RRY = 562;
  ellipse(RCX, RCY + 26, RRX, RRY, [110, 66, 26]);
  ellipse(RCX, RCY, RRX, RRY, [138, 90, 40]);
  const grainCols: RGB[] = [[214, 152, 74], [194, 130, 56], [230, 176, 92], [172, 112, 48], [240, 192, 112], [186, 122, 52]];
  for (let i = 0; i < 5600; i++) {
    const a = rr(0, Math.PI * 2), rad = Math.sqrt(rnd());
    const x = RCX + Math.cos(a) * rad * RRX * 0.99;
    const y = RCY + Math.sin(a) * rad * RRY * 0.99 - (1 - rad) * 26;
    let c = grainCols[(rnd() * grainCols.length) | 0];
    const shade = 1 - rad * 0.22 + Math.max(0, 0.16 - Math.hypot(x - 700, y - 560) / 9000);
    c = [Math.min(255, c[0] * shade), Math.min(255, c[1] * shade), Math.min(255, c[2] * shade)];
    grain(x, y, rr(13, 24), rr(4.2, 6.4), rr(0, Math.PI), c);
  }
  for (let i = 0; i < 64; i++) {
    const a = rr(0, Math.PI * 2), rad = Math.sqrt(rnd()) * 0.94;
    const x = RCX + Math.cos(a) * rad * RRX, y = RCY + Math.sin(a) * rad * RRY;
    disc(x, y, rr(7, 11), [86, 148, 62]); disc(x - 2, y - 2, 3, [150, 205, 110]);
  }
  for (let i = 0; i < 150; i++) {
    const a = rr(0, Math.PI * 2), rad = Math.sqrt(rnd()) * 0.95;
    grain(RCX + Math.cos(a) * rad * RRX, RCY + Math.sin(a) * rad * RRY, rr(6, 10), rr(4, 6), rr(0, Math.PI), [224, 122, 42]);
  }
  for (let i = 0; i < 130; i++) {
    const a = rr(0, Math.PI * 2), rad = Math.sqrt(rnd()) * 0.95;
    const x = RCX + Math.cos(a) * rad * RRX, y = RCY + Math.sin(a) * rad * RRY;
    disc(x, y, rr(6, 9), [96, 168, 74]); disc(x, y, rr(3, 4.5), [196, 226, 160]);
  }
  for (let i = 0; i < 30; i++) {
    const a = rr(0, Math.PI * 2), rad = Math.sqrt(rnd()) * 0.92;
    const x = RCX + Math.cos(a) * rad * RRX, y = RCY + Math.sin(a) * rad * RRY;
    disc(x, y, rr(7, 10), [196, 44, 32]); disc(x, y, rr(3.5, 5), [240, 150, 120]);
  }

  softDisc(760, 720, 620, [255, 214, 140], 0.13);
  softDisc(1330, 1330, 560, [70, 38, 14], 0.16);
  for (let i = 0; i < 5; i++) {
    const x = 520 + i * 54, y = 1408 + Math.abs(i - 2) * 18;
    ellipse(x + 5, y + 8, 60, 48, [70, 110, 52]);
    ellipse(x, y, 60, 48, [168, 205, 128]);
    ellipse(x, y, 46, 36, [208, 233, 172]);
    ellipse(x, y, 30, 22, [222, 240, 190]);
  }
  const tomato: Array<[number, number, number]> = [[1488, 1268, 0.5], [1552, 1348, 1.1], [1442, 1352, -0.2]];
  for (const [tx, ty, ta] of tomato) {
    softDisc(tx + 6, ty + 10, 74, [0, 0, 0], 0.3);
    for (let y = ty - 78; y <= ty + 78; y++) for (let x = tx - 78; x <= tx + 78; x++) {
      const dx = x - tx, dy = y - ty;
      const d = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx) - ta;
      if (d <= 74 && Math.abs(((ang + Math.PI * 3) % (Math.PI * 2)) - Math.PI) < 1.15) {
        px(x, y, d > 62 ? [178, 38, 28] : [224, 74, 52], 1);
      }
    }
    disc(tx + 14, ty + 8, 7, [246, 170, 140]); disc(tx - 12, ty + 20, 6, [246, 170, 140]);
  }

  const ECX = 1024, ECY = 905;
  softDisc(ECX + 26, ECY + 52, 500, [80, 44, 14], 0.5);
  const whiteR = (th: number): number =>
    458 * (1 + 0.1 * Math.sin(3 * th + 1.3) + 0.065 * Math.sin(5 * th + 0.5) + 0.05 * Math.sin(8 * th + 2.1) + 0.055 * Math.sin(2 * th + 4.0));
  for (let y = ECY - 520; y <= ECY + 520; y++) for (let x = ECX - 520; x <= ECX + 520; x++) {
    const dx = x - ECX, dy = y - ECY;
    const d = Math.hypot(dx, dy);
    const r = whiteR(Math.atan2(dy, dx));
    if (d <= r) {
      const t = d / r;
      let c = mix([253, 250, 242], [243, 233, 210], Math.max(0, (t - 0.7) / 0.3));
      if (t > 0.9 && rnd() < 0.55) c = mix(c, [196, 138, 70], 0.7 * (0.4 + 0.6 * Math.abs(Math.sin(Math.atan2(dy, dx) * 3 + 1.0))));
      if (t > 0.975) c = mix(c, [214, 170, 110], 0.3);
      px(x, y, c, 1);
    }
  }
  softDisc(ECX - 150, ECY - 170, 300, [255, 255, 255], 0.5);
  for (let i = 0; i < 26; i++) {
    const a = rr(0, Math.PI * 2), rad = rr(238, 330);
    disc(ECX + Math.cos(a) * rad, ECY + Math.sin(a) * rad * 0.92, rr(5, 11), [238, 226, 196], 0.85);
  }

  const YCX = 1024, YCY = 892, YR = 222;
  const yolkR = (th: number): number => YR * (1 + 0.028 * Math.sin(4 * th + 0.7) + 0.02 * Math.sin(7 * th + 2.0));
  for (let y = YCY - YR - 12; y <= YCY + YR + 12; y++) for (let x = YCX - YR - 12; x <= YCX + YR + 12; x++) {
    const dx = x - YCX, dy = y - YCY;
    const d = Math.hypot(dx, dy) / yolkR(Math.atan2(dy, dx));
    if (d <= 1) {
      let c = d < 0.45 ? mix([255, 198, 66], [250, 160, 28], d / 0.45) : mix([250, 160, 28], [210, 102, 6], (d - 0.45) / 0.55);
      if (d > 0.9) c = mix(c, [178, 84, 4], (d - 0.9) * 4.5);
      const lx = (x - (YCX - 70)) / YR, ly = (y - (YCY - 80)) / YR;
      const gl = Math.max(0, 1 - Math.hypot(lx, ly) * 1.6);
      c = mix(c, [255, 226, 140], gl * 0.45);
      px(x, y, c, 1);
    }
  }
  softDisc(YCX - 72, YCY - 84, 96, [255, 255, 255], 0.42);
  ellipse(YCX - 84, YCY - 94, 30, 20, [255, 255, 255], 0.8);
  disc(YCX - 40, YCY - 122, 11, [255, 255, 255], 0.6);

  for (let s = 0; s <= 1.0001; s += 0.01) {
    const x = 1172 + 128 * s + 34 * Math.sin(s * 3.1);
    const y = 1016 + 258 * s;
    const r = 15 + 13 * Math.sin(Math.min(1, s * 1.15) * Math.PI) + 9 * Math.max(0, s - 0.86) * 7;
    disc(x, y, r, mix([252, 170, 34], [236, 132, 14], s));
    disc(x - r * 0.35, y - r * 0.3, Math.max(2.5, r * 0.32), [255, 214, 120], 0.8);
  }
  disc(1318, 1292, 30, [242, 140, 16]);
  disc(1308, 1282, 11, [255, 210, 110], 0.9);
  for (let y = 1238; y <= 1346; y++) for (let x = 1180; x <= 1446; x++) {
    const dx = x - 1312, dy = (y - 1292) * 2.4;
    const d = Math.hypot(dx, dy) / (118 * (1 + 0.14 * Math.sin(3 * Math.atan2(dy, dx) + 1.0)));
    if (d <= 1) px(x, y, mix([248, 156, 24], [230, 120, 10], d), 1);
  }
  ellipse(1268, 1274, 52, 15, [255, 196, 86], 0.8);
  for (let s = 0; s <= 1; s += 0.06) {
    disc(1140 + 34 * s, 990 + 34 * s, 15 - 7 * s, [186, 94, 4]);
  }
  disc(1146, 994, 8, [255, 220, 140], 0.95);
  disc(1236, 1148, 13, [248, 158, 24]);
  disc(1232, 1142, 5, [255, 216, 130], 0.9);

  for (let i = 0; i < 46; i++) {
    const a = rr(0, Math.PI * 2), rad = rr(240, 400);
    grain(ECX + Math.cos(a) * rad, ECY + Math.sin(a) * rad * 0.9, rr(7, 12), rr(3, 4.5), rr(0, Math.PI), [150, 96, 40]);
  }
  for (let i = 0; i < 34; i++) {
    const a = rr(0, Math.PI * 2), rad = rr(250, 410);
    disc(ECX + Math.cos(a) * rad, ECY + Math.sin(a) * rad * 0.9, rr(3.5, 5.5), [198, 52, 36]);
  }
  for (let i = 0; i < 240; i++) {
    const a = rr(0, Math.PI * 2), rad = Math.sqrt(rnd());
    softDisc(RCX + Math.cos(a) * rad * RRX, RCY + Math.sin(a) * rad * RRY, rr(3, 7), [255, 244, 210], 0.28);
  }

  const steamX = [872, 1018, 1162, 1296];
  for (let k = 0; k < steamX.length; k++) {
    for (let s = 0; s <= 1.0001; s += 0.016) {
      const y = 770 - 460 * s;
      const x = steamX[k] + Math.sin(s * 5.6 + k * 1.7) * (24 + 36 * s);
      softDisc(x, y, 36 + 62 * s, [255, 255, 255], 0.115 * (1 - s * 0.5));
    }
  }

  for (let y = 1852; y < SS; y++) for (let x = 0; x < SS; x++) px(x, y, [16, 10, 6], 0.92);
  for (let x = 0; x < SS; x++) for (let y = 1852; y < 1859; y++) px(x, y, [201, 138, 61], 1);
  drawText("ONE EGG . LEFTOVER RICE . LEGEND", 1024, 1896, 8, [245, 231, 200]);

  for (let y = 0; y < SS; y++) for (let x = 0; x < SS; x++) {
    const d = Math.hypot(x - 1024, y - 1000) / 1450;
    const f = 1 - 0.3 * Math.max(0, Math.min(1, (d - 0.55) / 0.45));
    const i = (y * SS + x) * 4;
    buf[i] *= f; buf[i + 1] *= f; buf[i + 2] *= f;
  }
}

scene();
const rgb = new Uint8Array(OUT * OUT * 3);
for (let y = 0; y < OUT; y++) for (let x = 0; x < OUT; x++) {
  let r = 0, g = 0, b = 0;
  for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
    const i = ((y * 2 + dy) * SS + (x * 2 + dx)) * 4;
    r += buf[i]; g += buf[i + 1]; b += buf[i + 2];
  }
  const o = (y * OUT + x) * 3;
  rgb[o] = r / 4; rgb[o + 1] = g / 4; rgb[o + 2] = b / 4;
}
const png = encodePng(rgb, OUT, OUT);
const dir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
try {
  pagiMk(dir, { recursive: true });
  pagiWr(dir + "/entry.png", png);
} catch {
  pagiWr("entry.png", png);
}
