/**
 * Generates crisp RGBA PNG icons (16, 32, 48, 128) for XVault Pro
 * using pure Node.js (zero external dependencies).
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve('assets/icons');
fs.mkdirSync(OUT_DIR, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const r = size * 0.23; // corner radius

  function inRoundedRect(x, y) {
    const cx = Math.max(r, Math.min(size - r, x));
    const cy = Math.max(r, Math.min(size - r, y));
    const dx = x - cx;
    const dy = y - cy;
    return Math.sqrt(dx * dx + dy * dy) <= r;
  }

  // Distance to line segment
  function distToSeg(px, py, x1, y1, x2, y2) {
    const vx = x2 - x1;
    const vy = y2 - y1;
    const wx = px - x1;
    const wy = py - y1;
    const c1 = vx * wx + vy * wy;
    if (c1 <= 0) return Math.hypot(px - x1, py - y1);
    const c2 = vx * vx + vy * vy;
    if (c2 <= c1) return Math.hypot(px - x2, py - y2);
    const b = c1 / c2;
    return Math.hypot(px - (x1 + b * vx), py - (y1 + b * vy));
  }

  const stroke = Math.max(1.2, size * 0.085);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const fx = x + 0.5;
      const fy = y + 0.5;

      if (!inRoundedRect(fx, fy)) {
        rgba[idx + 3] = 0;
        continue;
      }

      // Diagonal sky (#1d9bf0) -> indigo (#6366f1) gradient
      const t = (fx / size + fy / size) * 0.5;
      let R = Math.round(29 + (99 - 29) * t);
      let G = Math.round(155 + (102 - 155) * t);
      let B = Math.round(240 + (241 - 240) * t);

      // Subtle inner top highlight
      if (fy < size * 0.14) {
        R = Math.min(255, R + 16);
        G = Math.min(255, G + 16);
        B = Math.min(255, B + 16);
      }

      // Draw crisp white download arrow + tray
      const dShaft = distToSeg(fx, fy, size * 0.5, size * 0.22, size * 0.5, size * 0.62);
      const dLeft = distToSeg(fx, fy, size * 0.31, size * 0.45, size * 0.5, size * 0.64);
      const dRight = distToSeg(fx, fy, size * 0.69, size * 0.45, size * 0.5, size * 0.64);
      const dTray = distToSeg(fx, fy, size * 0.26, size * 0.77, size * 0.74, size * 0.77);

      const minD = Math.min(dShaft, dLeft, dRight, dTray);
      if (minD <= stroke * 0.58) {
        R = 255;
        G = 255;
        B = 255;
      } else if (minD <= stroke * 0.72) {
        const a = 1 - (minD - stroke * 0.58) / (stroke * 0.14);
        R = Math.round(R + (255 - R) * a);
        G = Math.round(G + (255 - G) * a);
        B = Math.round(B + (255 - B) * a);
      }

      rgba[idx] = R;
      rgba[idx + 1] = G;
      rgba[idx + 2] = B;
      rgba[idx + 3] = 255;
    }
  }

  return encodePNG(size, size, rgba);
}

for (const size of [16, 32, 48, 128]) {
  const png = renderIcon(size);
  const outPath = path.join(OUT_DIR, `icon${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${outPath} (${png.length} bytes)`);
}
