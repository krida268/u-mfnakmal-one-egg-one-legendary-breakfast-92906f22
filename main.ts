import { createRequire as mkReqSunrise } from "node:module";
const reqSunrise = mkReqSunrise(import.meta.url);
const { mkdirSync: mkDirSunrise, writeFileSync: wrFileSunrise } = reqSunrise("node:fs");
const { deflateSync: deflateSunrise } = reqSunrise("node:zlib");

// ---- canvas ----
const W = 1024;
const H = 1024;
const fb = new Uint8ClampedArray(W * H * 4);

type Rgb = [number, number, number];

function blendPx(x: number, y: number, r: number, g: number, b: number, a: number): void {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  const i = (y * W + x) * 4;
  const ia = 1 - a;
  fb[i] = r * a + fb[i] * ia;
  fb[i + 1] = g * a + fb[i + 1] * ia;
  fb[i + 2] = b * a + fb[i + 2] * ia;
  fb[i + 3] = 255;
}

function lerpN(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function gradAt(stops: [number, Rgb][], t: number): Rgb {
  const tt = Math.max(0, Math.min(1, t));
  for (let s = 0; s < stops.length - 1; s++) {
    const [p0, c0] = stops[s];
    const [p1, c1] = stops[s + 1];
    if (tt >= p0 && tt <= p1) {
      const k = p1 === p0 ? 0 : (tt - p0) / (p1 - p0);
      return [lerpN(c0[0], c1[0], k), lerpN(c0[1], c1[1], k), lerpN(c0[2], c1[2], k)];
    }
  }
  return stops[stops.length - 1][1];
}

function fillVGrad(y0: number, y1: number, stops: [number, Rgb][]): void {
  for (let y = y0; y < y1; y++) {
    const c = gradAt(stops, (y - y0) / Math.max(1, y1 - y0));
    for (let x = 0; x < W; x++) blendPx(x, y, c[0], c[1], c[2], 1);
  }
}

function fillRect(x0: number, y0: number, w: number, h: number, c: Rgb, a = 1): void {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) blendPx(x, y, c[0], c[1], c[2], a);
}

function ellipseFill(cx: number, cy: number, rx: number, ry: number, c: Rgb, a = 1): void {
  const x0 = Math.floor(cx - rx), x1 = Math.ceil(cx + rx);
  const y0 = Math.floor(cy - ry), y1 = Math.ceil(cy + ry);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 1) blendPx(x, y, c[0], c[1], c[2], a);
    }
  }
}

function ellipseGrad(cx: number, cy: number, rx: number, ry: number, stops: [number, Rgb][]): void {
  const x0 = Math.floor(cx - rx), x1 = Math.ceil(cx + rx);
  const y0 = Math.floor(cy - ry), y1 = Math.ceil(cy + ry);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      const d2 = dx * dx + dy * dy;
      if (d2 <= 1) {
        const c = gradAt(stops, Math.sqrt(d2));
        blendPx(x, y, c[0], c[1], c[2], 1);
      }
    }
  }
}

function radialGlow(cx: number, cy: number, r: number, c: Rgb, maxA: number): void {
  const x0 = Math.floor(cx - r), x1 = Math.ceil(cx + r);
  const y0 = Math.floor(cy - r), y1 = Math.ceil(cy + r);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d < r) {
        const k = 1 - d / r;
        blendPx(x, y, c[0], c[1], c[2], maxA * k * k);
      }
    }
  }
}

function polyFill(pts: [number, number][], c: Rgb, a = 1): void {
  let minY = Infinity, maxY = -Infinity;
  for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  const yStart = Math.max(0, Math.floor(minY)), yEnd = Math.min(H - 1, Math.ceil(maxY));
  for (let y = yStart; y <= yEnd; y++) {
    const yy = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const [xa, ya] = pts[i];
      const [xb, yb] = pts[(i + 1) % pts.length];
      if ((ya <= yy && yb > yy) || (yb <= yy && ya > yy)) {
        xs.push(xa + ((yy - ya) / (yb - ya)) * (xb - xa));
      }
    }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xa = Math.max(0, Math.round(xs[i])), xb = Math.min(W - 1, Math.round(xs[i + 1]));
      for (let x = xa; x <= xb; x++) blendPx(x, y, c[0], c[1], c[2], a);
    }
  }
}

function thickLine(x0: number, y0: number, x1: number, y1: number, w: number, c: Rgb, a = 1): void {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist / 2));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    ellipseFill(lerpN(x0, x1, t), lerpN(y0, y1, t), w / 2, w / 2, c, a);
  }
}

function strokePath(pts: [number, number][], w: number, c: Rgb, a = 1): void {
  for (let i = 0; i + 1 < pts.length; i++) {
    thickLine(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, c, a);
  }
}

// deterministic PRNG
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261206);

// ---- scene: dawn sky ----
fillVGrad(0, 650, [
  [0, [36, 20, 54]],
  [0.42, [92, 35, 71]],
  [0.72, [180, 74, 46]],
  [1, [240, 160, 60]],
]);
radialGlow(512, 520, 470, [255, 192, 92], 0.5);

// distant hills
function hillBand(baseY: number, amp: number, freq: number, phase: number, c: Rgb, a: number): void {
  const pts: [number, number][] = [];
  for (let x = 0; x <= W; x += 16) pts.push([x, baseY + amp * Math.sin(x / freq + phase)]);
  pts.push([W, 700], [0, 700]);
  polyFill(pts, c, a);
}
hillBand(588, 20, 150, 0.4, [67, 32, 74], 0.85);
hillBand(620, 15, 115, 2.1, [51, 24, 58], 0.95);

// birds
function bird(x: number, y: number, s: number): void {
  const pts: [number, number][] = [
    [x - 14 * s, y], [x - 5 * s, y - 6 * s], [x, y - 1 * s], [x + 5 * s, y - 6 * s], [x + 14 * s, y],
  ];
  strokePath(pts, 3, [40, 20, 34], 0.85);
}
bird(238, 292, 1);
bird(292, 322, 0.7);
bird(768, 252, 0.9);

// ---- table ----
fillVGrad(650, H, [
  [0, [74, 44, 23]],
  [0.35, [58, 33, 16]],
  [1, [36, 19, 7]],
]);
for (let y = 706; y < H; y += 64) fillRect(0, y, W, 2, [20, 10, 4], 0.22);

// plate shadow
ellipseFill(512, 866, 440, 58, [0, 0, 0], 0.28);
ellipseFill(512, 860, 420, 50, [0, 0, 0], 0.22);

// ---- plate ----
ellipseFill(512, 730, 448, 168, [206, 184, 148]);
ellipseFill(512, 720, 448, 168, [246, 238, 218]);
ellipseFill(512, 716, 404, 140, [236, 220, 190]);

// ---- rice terraces on the plate ----
const PCX = 512, PCY = 716, PRX = 404, PRY = 140;
const bandTops = [612, 648, 688, 732, 780, 832];
const bandColors: Rgb[] = [
  [222, 164, 62], [206, 140, 48], [232, 178, 78], [198, 128, 42], [226, 170, 70], [190, 120, 40],
];
function plateTopY(x: number): number {
  const u = (x - PCX) / PRX;
  return PCY - PRY * Math.sqrt(Math.max(0, 1 - u * u));
}
function bandTopY(i: number, x: number): number {
  const u = (x - PCX) / PRX;
  const raw = bandTops[i] + 26 * u * u + 6 * Math.sin(x / 90 + i * 1.7);
  return Math.max(raw, plateTopY(x) + 3);
}
function plateBottomY(x: number): number {
  const u = (x - PCX) / PRX;
  return PCY + PRY * Math.sqrt(Math.max(0, 1 - u * u));
}
function bandBottomY(i: number, x: number): number {
  const next = i + 1 < bandTops.length ? bandTopY(i + 1, x) : Infinity;
  return Math.min(next, plateBottomY(x));
}
for (let i = 0; i < bandTops.length; i++) {
  const top: [number, number][] = [];
  const bot: [number, number][] = [];
  for (let x = PCX - PRX; x <= PCX + PRX; x += 4) {
    const yt = bandTopY(i, x), yb = bandBottomY(i, x);
    if (yb > yt + 1) { top.push([x, yt]); bot.push([x, yb]); }
  }
  if (top.length > 1) polyFill([...top, ...bot.reverse()], bandColors[i]);
  // sunlit step edge
  const edge: [number, number][] = [];
  for (let x = PCX - PRX; x <= PCX + PRX; x += 6) {
    if (bandBottomY(i, x) > bandTopY(i, x) + 2) edge.push([x, bandTopY(i, x)]);
  }
  if (edge.length > 1) strokePath(edge, 3, [255, 222, 152], 0.5);
}

// rice grains + garnish flecks
const grainPalette: Rgb[] = [[232, 179, 75], [217, 154, 53], [201, 127, 42], [242, 205, 126], [170, 105, 36]];
for (let i = 0; i < bandTops.length; i++) {
  for (let g = 0; g < 320; g++) {
    const x = PCX - PRX + rng() * 2 * PRX;
    const yt = bandTopY(i, x), yb = bandBottomY(i, x);
    if (yb - yt < 6) continue;
    const y = yt + rng() * (yb - yt);
    ellipseFill(x, y, 3.4, 1.7, grainPalette[Math.floor(rng() * grainPalette.length)], 0.85);
  }
}
for (let n = 0; n < 16; n++) {
  const i = 3 + Math.floor(rng() * 3);
  const x = PCX - PRX + 40 + rng() * (2 * PRX - 80);
  const yt = bandTopY(i, x), yb = bandBottomY(i, x);
  if (yb - yt < 8) continue;
  const y = yt + 4 + rng() * (yb - yt - 8);
  ellipseFill(x, y, 5, 5, [198, 48, 38], 0.95);
  ellipseFill(x, y, 2.4, 2.4, bandColors[i], 1);
}
for (let n = 0; n < 18; n++) {
  const i = 3 + Math.floor(rng() * 3);
  const x = PCX - PRX + 40 + rng() * (2 * PRX - 80);
  const yt = bandTopY(i, x), yb = bandBottomY(i, x);
  if (yb - yt < 8) continue;
  const y = yt + 4 + rng() * (yb - yt - 8);
  ellipseFill(x, y, 4, 4, [74, 160, 74], 0.95);
  ellipseFill(x, y, 1.8, 1.8, bandColors[i], 1);
}

// ---- egg-white cloud at the yolk's feet ----
ellipseFill(512, 672, 205, 26, [150, 100, 44], 0.35);
ellipseFill(512, 652, 208, 40, [255, 248, 232], 0.96);
ellipseFill(428, 640, 92, 30, [255, 248, 232], 0.96);
ellipseFill(598, 642, 96, 32, [255, 248, 232], 0.96);
ellipseFill(512, 636, 152, 30, [255, 252, 242], 0.92);

// ---- the yolk sun ----
ellipseGrad(512, 548, 122, 118, [
  [0, [255, 226, 124]],
  [0.55, [250, 183, 49]],
  [0.85, [240, 140, 32]],
  [1, [214, 110, 24]],
]);
ellipseFill(466, 500, 34, 20, [255, 246, 200], 0.5);
ellipseFill(456, 490, 14, 8, [255, 252, 230], 0.8);
// halo ring
{
  const ring: [number, number][] = [];
  for (let s = 0; s <= 72; s++) {
    const a = (s / 72) * Math.PI * 2;
    ring.push([512 + 136 * Math.cos(a), 548 + 132 * Math.sin(a)]);
  }
  strokePath(ring, 3, [255, 205, 110], 0.3);
}
// runny drip onto the terraces
ellipseGrad(512, 676, 15, 36, [
  [0, [250, 190, 60]],
  [1, [232, 130, 30]],
]);
ellipseFill(512, 712, 27, 8, [240, 150, 40], 0.9);

// ---- steam wisps rising like a crown ----
for (let k = -2; k <= 2; k++) {
  const pts: [number, number][] = [];
  for (let s = 0; s <= 20; s++) {
    const t = s / 20;
    pts.push([512 + k * 34 + Math.sin(t * 4.2 + k * 1.3) * 16 * (0.4 + t), 438 - t * 132]);
  }
  strokePath(pts, 8, [255, 250, 240], 0.13);
  strokePath(pts, 4, [255, 250, 240], 0.16);
}
// faint crown arc above the yolk
{
  const arc: [number, number][] = [];
  for (let s = 0; s <= 40; s++) {
    const a = Math.PI * (1.08 + (s / 40) * 0.84);
    arc.push([512 + 152 * Math.cos(a), 548 + 148 * Math.sin(a)]);
  }
  strokePath(arc, 4, [255, 214, 120], 0.18);
}

// ---- farmer silhouette on a terrace step ----
const SIL: Rgb = [30, 16, 6];
thickLine(331, 742, 327, 716, 5, SIL, 0.95);
thickLine(335, 742, 339, 716, 5, SIL, 0.95);
polyFill([[325, 718], [341, 718], [338, 694], [328, 694]], SIL, 0.95);
ellipseFill(333, 688, 6, 6, SIL, 0.95);
polyFill([[317, 684], [349, 684], [333, 671]], SIL, 0.95);
thickLine(338, 700, 357, 725, 4, SIL, 0.95);
thickLine(357, 725, 365, 718, 4, SIL, 0.95);
ellipseFill(317, 732, 8, 6, SIL, 0.9);

// small hut silhouette on the right terraces
polyFill([[672, 630], [710, 630], [691, 615]], [36, 20, 10], 0.92);
fillRect(677, 630, 28, 20, [36, 20, 10], 0.92);
fillRect(688, 638, 6, 12, [255, 190, 90], 0.85);

// ---- vignette ----
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - 512, y - 512);
    if (d > 520) {
      const t = Math.min(1, (d - 520) / 260);
      blendPx(x, y, 10, 5, 8, 0.26 * t * t);
    }
  }
}

// ---- caption ----
fillRect(0, 922, W, 102, [18, 9, 4], 0.88);
fillRect(120, 936, 784, 2, [245, 200, 107], 0.85);

const GLYPHS: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};
function drawText(text: string, centerX: number, yTop: number, scale: number, c: Rgb): void {
  const advance = 6 * scale;
  const totalW = text.length * advance - scale;
  let x = Math.round(centerX - totalW / 2);
  for (const ch of text) {
    const glyph = GLYPHS[ch] ?? GLYPHS[" "];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (glyph[row][col] === "1") fillRect(x + col * scale, yTop + row * scale, scale, scale, c);
      }
    }
    x += advance;
  }
}
drawText("ONE EGG. ONE SUNRISE. LEGENDARY.", 512, 952, 4, [245, 200, 107]);

// ---- PNG encode (filter Sub, zlib) ----
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
const raw = Buffer.alloc(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  const rowOff = y * (1 + W * 4);
  raw[rowOff] = 1;
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const o = rowOff + 1 + x * 4;
    for (let ch = 0; ch < 4; ch++) {
      const left = x > 0 ? fb[i + ch - 4] : 0;
      raw[o + ch] = (fb[i + ch] - left) & 0xff;
    }
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSunrise(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
mkDirSunrise(outDir, { recursive: true });
wrFileSunrise(outDir + "/entry.png", png);
