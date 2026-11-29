// Builds all app icons from the portrait in assets/logo-portrait.jpg.
// Run after changing the image:  node scripts/make-icons.mjs
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(root, "assets", "logo-portrait.jpg");
const OUT = path.join(root, "public", "icons");
fs.mkdirSync(OUT, { recursive: true });

// Square crops of the source image (in source pixels).
// `face` is tight on the head so it reads well at small sizes;
// `safe` is wider, for Android "maskable" icons, which get cut to a circle/squircle.
const CROPS = {
  face: { left: 140, top: 38, width: 256, height: 256 },
  safe: { left: 95, top: 0, width: 340, height: 340 },
};

const icon = (crop, size, file) =>
  sharp(SRC)
    .extract(CROPS[crop])
    .resize(size, size)
    .png()
    .toFile(path.join(OUT, file));

await Promise.all([
  icon("face", 180, "apple-touch-icon.png"),
  icon("face", 192, "icon-192.png"),
  icon("face", 512, "icon-512.png"),
  icon("safe", 512, "icon-maskable-512.png"),
  icon("face", 64, "favicon-64.png"),
]);
console.log("Icons written to public/icons/");
