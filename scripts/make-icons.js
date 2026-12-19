// Draws the app icons (PNG) from the logo shapes, without any dependency:
// shapes are rasterised with 4×4 supersampling, PNG written with node:zlib.
// Run once after changing the logo: node scripts/make-icons.js
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BG = [0x0b, 0x0b, 0x0d];
// Logo bars on a 32-unit grid: [x, y1, y2, colour], stroke width 3, round caps.
const BARS = [
  [4, 14, 18, '#ffb020'],
  [8, 9, 22, '#ffb020'],
  [12, 6, 25, '#4fa3ff'],
  [16, 11, 21, '#4fa3ff'],
  [20, 13, 26, '#b57bff'],
  [24, 8, 22, '#b57bff'],
  [28, 12, 18, '#3dd9a0'],
];
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/**
 * @param {number} size pixels
 * @param {object} o
 * @param {number} o.radius corner radius of the background, in grid units (0 = square)
 * @param {number} o.scale logo size relative to the icon (maskable icons keep a safe zone)
 */
function draw(size, { radius, scale }) {
  const px = new Uint8Array(size * size * 4);
  const S = 4;
  const unit = size / 32;
  const shape = (gx, gy) => {
    // Background: rounded square over the whole icon.
    const r = radius;
    const cx = Math.min(Math.max(gx, r), 32 - r);
    const cy = Math.min(Math.max(gy, r), 32 - r);
    if (gx < 0 || gy < 0 || gx > 32 || gy > 32 || (gx - cx) ** 2 + (gy - cy) ** 2 > r * r + 1e-9) return null;
    // Logo, scaled around the centre.
    const lx = 16 + (gx - 16) / scale;
    const ly = 16 + (gy - 16) / scale;
    for (const [x, y1, y2, c] of BARS) {
      const dy = ly < y1 ? y1 - ly : ly > y2 ? ly - y2 : 0;
      if ((lx - x) ** 2 + dy ** 2 <= 1.5 ** 2) return hex(c);
    }
    return BG;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const c = shape((x + (sx + 0.5) / S) / unit, (y + (sy + 0.5) / S) / unit);
          if (!c) continue;
          r += c[0];
          g += c[1];
          b += c[2];
          a++;
        }
      }
      const i = (y * size + x) * 4;
      if (a) {
        px[i] = Math.round(r / a);
        px[i + 1] = Math.round(g / a);
        px[i + 2] = Math.round(b / a);
      }
      px[i + 3] = Math.round((255 * a) / (S * S));
    }
  }
  return png(size, px);
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync('public/icon-192.png', draw(192, { radius: 8, scale: 1 }));
writeFileSync('public/icon-512.png', draw(512, { radius: 8, scale: 1 }));
// Maskable: full-bleed background, logo inside the 80 % safe zone.
writeFileSync('public/icon-maskable-512.png', draw(512, { radius: 0, scale: 0.7 }));
// iOS home screen: square (iOS rounds the corners itself).
writeFileSync('public/apple-touch-icon.png', draw(180, { radius: 0, scale: 0.85 }));
