#!/usr/bin/env node
/**
 * Generate application and tray PNG icons for 小待办.
 *
 * Draws the mint rounded-square smiley Logo from the approved design
 * (ZCOOL / hand-drawn mascot) with supersampling and writes:
 *   src/assets/icons/app.png   256 x 256
 *   src/assets/icons/tray.png   32 x 32
 *
 * No runtime dependency: uses only Node's built-in zlib/fs.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '..', 'src', 'assets', 'icons');

/* ---------- tiny RGBA canvas ---------- */
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;
const hex = (h) => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255
];

const COLORS = {
  mint: hex('#3E9B82'),
  white: hex('#FFFDF8'),
  cheek: hex('#FFC9B0'),
  star: hex('#F4C76B')
};

/* ---------- geometry (normalized from the 24x24 logo viewBox) ---------- */
const N = (v) => v / 24;
const RECT = { cx: 0.5, cy: 0.5, half: N(10.5), r: N(7) };
const EYES = [
  { x: N(9.1), y: N(10.7), r: N(1.25) },
  { x: N(14.9), y: N(10.7), r: N(1.25) }
];
const CHEEKS = [
  { x: N(6.6), y: N(13.1), rx: N(1.35), ry: N(1.0) },
  { x: N(17.4), y: N(13.1), rx: N(1.35), ry: N(1.0) }
];

// Smile stroke sampled from the two cubic curves in the design path.
const SMILE_POINTS = (() => {
  const pts = [];
  const cubic = (p0, p1, p2, p3, steps) => {
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - t;
      const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
      const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
      pts.push([x, y]);
    }
  };
  cubic([9.3, 14.1], [10.0, 14.95], [10.9, 15.35], [12.0, 15.35], 28);
  cubic([12.0, 15.35], [13.1, 15.35], [14.0, 14.95], [14.7, 14.1], 28);
  return pts.map(([x, y]) => [N(x), N(y)]);
})();
const SMILE_HALF_WIDTH = N(1.6) / 2;

// Four-point sparkle in the upper-right corner.
const STAR = (() => {
  const cx = N(19.2);
  const cy = N(5.1);
  const outer = N(1.9);
  const inner = N(0.55);
  const pts = [];
  for (let i = 0; i < 8; i++) {
    const ang = -Math.PI / 2 + (i * Math.PI) / 4;
    const r = i % 2 === 0 ? outer : inner;
    pts.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]);
  }
  return pts;
})();

function insideRoundedRect(x, y) {
  const qx = Math.abs(x - RECT.cx) - (RECT.half - RECT.r);
  const qy = Math.abs(y - RECT.cy) - (RECT.half - RECT.r);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  const d = Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - RECT.r;
  return d < 0;
}

function insideEllipse(x, y, e) {
  const dx = (x - e.x) / e.rx;
  const dy = (y - e.y) / e.ry;
  return dx * dx + dy * dy < 1;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  let t = len2 > 0 ? (wx * vx + wy * vy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}

function nearSmile(x, y) {
  for (let i = 0; i < SMILE_POINTS.length - 1; i++) {
    const a = SMILE_POINTS[i];
    const b = SMILE_POINTS[i + 1];
    if (distToSegment(x, y, a[0], a[1], b[0], b[1]) < SMILE_HALF_WIDTH) return true;
  }
  return false;
}

function insidePolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/* Paint one sample point: returns [r, g, b, a] in 0..1, source-over. */
function sample(x, y) {
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  const over = (c, alpha) => {
    if (alpha <= 0) return;
    const na = alpha + a * (1 - alpha);
    if (na <= 0) return;
    r = (c[0] * alpha + r * a * (1 - alpha)) / na;
    g = (c[1] * alpha + g * a * (1 - alpha)) / na;
    b = (c[2] * alpha + b * a * (1 - alpha)) / na;
    a = na;
  };

  if (!insideRoundedRect(x, y)) return [0, 0, 0, 0];
  over(COLORS.mint, 1);

  for (const cheek of CHEEKS) {
    if (insideEllipse(x, y, cheek)) over(COLORS.cheek, 0.9);
  }
  for (const eye of EYES) {
    if (Math.hypot(x - eye.x, y - eye.y) < eye.r) over(COLORS.white, 1);
  }
  if (nearSmile(x, y)) over(COLORS.white, 1);
  if (insidePolygon(x, y, STAR)) over(COLORS.star, 1);

  return [r, g, b, a];
}

function render(size, ss) {
  const data = Buffer.alloc(size * size * 4);
  const inv = 1 / ss;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) * inv) / size;
          const y = (py + (sy + 0.5) * inv) / size;
          const c = sample(x, y);
          const ca = c[3];
          // Accumulate premultiplied color for correct averaging over transparency.
          r += c[0] * ca;
          g += c[1] * ca;
          b += c[2] * ca;
          a += ca;
        }
      }
      const total = ss * ss;
      const alpha = a / total;
      const out = (py * size + px) * 4;
      if (alpha > 0) {
        data[out] = Math.round(clamp01(r / a) * 255);
        data[out + 1] = Math.round(clamp01(g / a) * 255);
        data[out + 2] = Math.round(clamp01(b / a) * 255);
        data[out + 3] = Math.round(clamp01(alpha) * 255);
      } else {
        data[out] = 0;
        data[out + 1] = 0;
        data[out + 2] = 0;
        data[out + 3] = 0;
      }
    }
  }
  return data;
}

/* ---------- minimal PNG encoder ---------- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(size, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

function writeIcon(name, size, ss) {
  const rgba = render(size, ss);
  const png = encodePng(size, rgba);
  const file = path.join(outDir, name);
  fs.writeFileSync(file, png);
  console.log(`wrote ${path.relative(process.cwd(), file)} (${size}x${size}, ${png.length} bytes)`);
}

fs.mkdirSync(outDir, { recursive: true });
writeIcon('app.png', 256, 4);
writeIcon('tray.png', 32, 8);
