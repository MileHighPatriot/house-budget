// Draws the app icons (a white house on blue) as PNG files, with no image
// libraries. Run: node scripts/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const BLUE = [27, 100, 190];
const WHITE = [255, 255, 255];

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** scale: how much of the canvas the house fills (smaller for maskable icons). */
function icon(size, scale, rounded) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = rounded ? size * 0.22 : 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // position in a -1..1 box around the centre, scaled
      const u = ((x + 0.5) / size - 0.5) * 2 / scale;
      const v = ((y + 0.5) / size - 0.5) * 2 / scale;
      const roof = v >= -0.62 && v < -0.08 && Math.abs(u) <= (v + 0.62) * 1.25;
      const body = v >= -0.08 && v <= 0.6 && Math.abs(u) <= 0.5;
      const door = v >= 0.18 && v <= 0.6 && Math.abs(u) <= 0.13;
      const colour = (roof || body) && !door ? WHITE : BLUE;
      // rounded corners (transparent outside)
      const cx = Math.min(x + 0.5, size - x - 0.5);
      const cy = Math.min(y + 0.5, size - y - 0.5);
      const outside = cx < radius && cy < radius && Math.hypot(radius - cx, radius - cy) > radius;
      const i = y * (size * 4 + 1) + 1 + x * 4;
      raw[i] = colour[0];
      raw[i + 1] = colour[1];
      raw[i + 2] = colour[2];
      raw[i + 3] = outside ? 0 : 255;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

writeFileSync('public/icons/icon-192.png', icon(192, 0.8, true));
writeFileSync('public/icons/icon-512.png', icon(512, 0.8, true));
writeFileSync('public/icons/maskable-512.png', icon(512, 0.56, false));
writeFileSync('public/icons/apple-touch-icon.png', icon(180, 0.74, false));
console.log('icons written to public/icons');
