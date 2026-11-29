// Draws the InstaMed app icon (teal->indigo gradient with a white cross) as PNG files.
// Run once with: node scripts/make-icons.mjs   (no extra packages needed)
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");
fs.mkdirSync(out, { recursive: true });

const A = [0x0e, 0xa5, 0xa4]; // teal (bottom-left)
const B = [0x63, 0x66, 0xf1]; // indigo (top-right)

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// Full-bleed square: iOS and Android cut the rounded corners themselves.
// `inset` shrinks the cross so it stays inside Android's "maskable" safe zone.
function drawIcon(size, inset = 1) {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  const arm = (size * 0.085 * inset); // half-width of each cross arm
  const len = (size * 0.27 * inset); // half-length of each cross arm
  const c = size / 2;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const t = (x + (size - y)) / (2 * size); // diagonal gradient
      let px = A.map((a, i) => Math.round(a + (B[i] - a) * t));
      const dx = Math.abs(x + 0.5 - c), dy = Math.abs(y + 0.5 - c);
      if ((dx <= arm && dy <= len) || (dy <= arm && dx <= len)) px = [255, 255, 255];
      raw.set(px, y * (size * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const files = {
  "apple-touch-icon.png": drawIcon(180),
  "icon-192.png": drawIcon(192),
  "icon-512.png": drawIcon(512),
  "icon-maskable-512.png": drawIcon(512, 0.8),
};
for (const [name, png] of Object.entries(files)) fs.writeFileSync(path.join(out, name), png);
console.log("Icons written to public/icons/");
