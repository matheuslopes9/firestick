'use strict';

/**
 * Desenha o ícone do app (monitor + pulso, o mesmo do app da TV) e grava PNGs
 * sem dependências: src/assets/icon.png (256 px, .exe/janela) e tray.png (32 px).
 * Uso: node scripts/make-icons.js
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const GRID = 48;
const SUPERSAMPLE = 4;
const BG = [15, 23, 42];
const BLUE = [91, 140, 255];
const GREEN = [54, 211, 154];

function insideRoundedRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function distanceToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const PULSE = [[13, 21], [19, 21], [21.5, 16], [25, 25.5], [27.5, 21], [35, 21]];

/** Cor do ponto (coordenadas na grade 48×48) ou null se transparente. */
function colorAt(x, y) {
  if (!insideRoundedRect(x, y, 0, 0, GRID, GRID, 9)) return null;
  for (let i = 0; i < PULSE.length - 1; i++) {
    if (distanceToSegment(x, y, PULSE[i], PULSE[i + 1]) <= 1.25) return GREEN;
  }
  const outer = insideRoundedRect(x, y, 8, 9, 40, 33, 2.5);
  const inner = insideRoundedRect(x, y, 10.6, 11.6, 37.4, 30.4, 1);
  if (outer && !inner) return BLUE;
  if (insideRoundedRect(x, y, 20, 33, 28, 37, 0.1) || insideRoundedRect(x, y, 14, 37, 34, 39.6, 1.2)) return BLUE;
  return BG;
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const step = GRID / size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          const color = colorAt((px + (sx + 0.5) / SUPERSAMPLE) * step, (py + (sy + 0.5) / SUPERSAMPLE) * step);
          if (color) { r += color[0]; g += color[1]; b += color[2]; a += 1; }
        }
      }
      const i = (py * size + px) * 4;
      const samples = SUPERSAMPLE * SUPERSAMPLE;
      pixels[i] = a ? Math.round(r / a) : 0;
      pixels[i + 1] = a ? Math.round(g / a) : 0;
      pixels[i + 2] = a ? Math.round(b / a) : 0;
      pixels[i + 3] = Math.round((255 * a) / samples);
    }
  }
  return pixels;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits por canal
  header[9] = 6; // RGBA
  const rows = [];
  for (let y = 0; y < size; y++) {
    rows.push(Buffer.from([0]), rgba.subarray(y * size * 4, (y + 1) * size * 4));
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = path.join(__dirname, '..', 'src', 'assets');
fs.mkdirSync(outDir, { recursive: true });
for (const [name, size] of [['icon.png', 256], ['tray.png', 32]]) {
  fs.writeFileSync(path.join(outDir, name), encodePng(size, render(size)));
  console.log(`gerado ${name} (${size}×${size})`);
}
