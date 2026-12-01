/**
 * Generates PWA icons with zero dependencies (manual PNG writer: CRC32 +
 * node:zlib deflate). Run once: `node scripts/make-icons.mjs`.
 * Output: icons/icon-192.png, icons/icon-512.png (content centered with
 * maskable-safe padding).
 */
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "icons");
mkdirSync(outDir, { recursive: true });

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function writePng(size, rgba) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    raw[y * (1 + size * 4)] = 0; // filter: none
    Buffer.from(rgba[y]).copy(raw, y * (1 + size * 4) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return png;
}

// Palette: haunted night, pumpkin, leaf, abyss.
const BG = [20, 9, 31, 255];
const SKIN = [255, 123, 28, 255];
const SKIN_DK = [196, 82, 8, 255];
const LEAF = [61, 122, 52, 255];
const DARK = [26, 11, 46, 255];

function draw(size) {
  const px = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => [...BG]),
  );
  const cx = size / 2;
  const cy = size * 0.56;
  const R = size * 0.30; // maskable-safe: content inside ~80% circle
  const set = (x, y, c) => {
    x |= 0;
    y |= 0;
    if (x >= 0 && y >= 0 && x < size && y < size) px[y][x] = [...c];
  };
  // Pumpkin body: two overlapping lobes, darker rim.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - cx) / R;
      const dy = (y - cy) / (R * 0.88);
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= 1) {
        const shade = 1 - 0.35 * Math.pow(d, 2);
        set(x, y, [Math.round(SKIN[0] * shade), Math.round(SKIN[1] * shade), Math.round(SKIN[2] * shade), 255]);
      }
      if (d > 0.9 && d <= 1.06) set(x, y, SKIN_DK);
    }
  }
  // Stem.
  const sw = size * 0.05;
  for (let y = cy - R * 1.28; y < cy - R * 0.82; y++) {
    for (let x = cx - sw / 2; x < cx + sw / 2; x++) set(x, y, LEAF);
  }
  // Face: triangle eyes + jagged grin, carved dark.
  const eye = (ex, ey, s) => {
    for (let r = 0; r < s; r++) {
      const w = (r / s) * s;
      for (let x = ex - w / 2; x <= ex + w / 2; x++) set(x, ey + r, DARK);
    }
  };
  eye(cx - R * 0.36, cy - R * 0.28, R * 0.30);
  eye(cx + R * 0.36, cy - R * 0.28, R * 0.30);
  const my = cy + R * 0.28;
  const mw = R * 1.05;
  const teeth = 5;
  for (let i = 0; i <= mw; i++) {
    const t = i / mw;
    const jag = (i % Math.ceil(mw / teeth)) / Math.ceil(mw / teeth);
    const h = R * 0.10 + jag * R * 0.10;
    for (let y = my; y < my + h; y++) set(cx - mw / 2 + i, y, DARK);
  }
  // Flatten rows to Uint8Array.
  return px.map((row) => Uint8Array.from(row.flat()));
}

for (const size of [192, 512]) {
  writeFileSync(join(outDir, `icon-${size}.png`), writePng(size, draw(size)));
  console.log(`icons/icon-${size}.png written`);
}
