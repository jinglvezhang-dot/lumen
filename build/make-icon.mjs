// Generates lumen/app/assets/icons/lumen.ico (+ a preview PNG) without any deps.
// Visual: dark rounded tile, soft violet glow, ring + three waveform bars (brand mark).
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve(process.argv[2] || 'app/assets/icons');
fs.mkdirSync(OUT_DIR, { recursive: true });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mix = (a, b, t) => a + (b - a) * t;

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

// signed distance to rounded rect [x0,y0,x1,y1] with radius r (negative inside)
function sdRoundRect(px, py, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hx = (x1 - x0) / 2 - r;
  const hy = (y1 - y0) / 2 - r;
  const qx = Math.abs(px - cx) - hx;
  const qy = Math.abs(py - cy) - hy;
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.sqrt(ax * ax + ay * ay) + Math.min(Math.max(qx, qy), 0) - r;
}

// signed distance to a capsule (line segment with round caps), negative inside
function sdCapsule(px, py, ax, ay, bx, by, r) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy), 0, 1);
  const qx = px - (ax + dx * t);
  const qy = py - (ay + dy * t);
  return Math.sqrt(qx * qx + qy * qy) - r;
}

// design space is 32 x 32 (matches #mark-lumen viewBox), scaled to `size`
function shade(x, y, size, unit, small) {
  // returns [r,g,b,a] for design coords (x,y)
  const S = size;
  const px = x * unit;
  const py = y * unit;

  // tile
  const tileD = sdRoundRect(px, py, 0.4 * unit, 0.4 * unit, S - 0.4 * unit, S - 0.4 * unit, 7.2 * unit);
  if (tileD > 0.75) return [0, 0, 0, 0];
  const tileA = 1 - smoothstep(-0.75, 0.75, tileD);
  const g = clamp(py / S, 0, 1);
  let r = mix(34, 9, g);
  let gg = mix(29, 10, g);
  let b = mix(62, 19, g);
  // violet glow top-left
  const gx = px - S * 0.36;
  const gy = py - S * 0.3;
  const glow = Math.exp(-(gx * gx + gy * gy) / (S * S * 0.2)) * 0.55;
  r = mix(r, 111, glow);
  gg = mix(gg, 92, glow);
  b = mix(b, 255, glow);
  // subtle inner light rim at the top
  const rim = (1 - smoothstep(0, 2.2 * unit, Math.abs(tileD + 1.1 * unit))) * 0.1 * (1 - g);
  r += 255 * rim;
  gg += 255 * rim;
  b += 255 * rim;

  // ring
  const cx = 16 * unit;
  const cy = 16 * unit;
  const ringR = 12 * unit;
  const ringW = (small ? 1.45 : 1.15) * unit;
  const dRing = Math.abs(Math.sqrt((px - cx) ** 2 + (py - cy) ** 2) - ringR) - ringW / 2;
  const ringA = (1 - smoothstep(-0.5, 0.5, dRing)) * (small ? 0.42 : 0.3);

  // bars
  const barW = (small ? 2.35 : 1.9) * unit;
  const br = barW / 2;
  const bars = [
    [11.2 * unit, 13.6 * unit, 11.2 * unit, 18.4 * unit],
    [16.0 * unit, 10.6 * unit, 16.0 * unit, 21.4 * unit],
    [20.8 * unit, 14.6 * unit, 20.8 * unit, 17.4 * unit],
  ];
  let barA = 0;
  for (const [ax, ay, bx, by] of bars) {
    const d = sdCapsule(px, py, ax, ay, bx, by, br);
    barA = Math.max(barA, 1 - smoothstep(-0.5, 0.5, d));
  }

  // ring under bars, white-ish fill
  const wa = ringA * (1 - barA);
  let ar = 250;
  let ag = 248;
  let ab = 244;
  r = mix(r, ar, wa);
  gg = mix(gg, ag, wa);
  b = mix(b, ab, wa);
  const total = barA + wa;
  if (barA > 0) {
    const w = clamp(barA, 0, 1);
    r = mix(r, ar, w * (1 - wa));
    gg = mix(gg, ag, w * (1 - wa));
    b = mix(b, ab, w * (1 - wa));
  }
  // recompute properly: composite ring then bars over tile
  // (kept simple: bars and ring are both near-white)
  let R = mix(mix(34, 9, g), 250, clamp(wa + barA * (1 - wa), 0, 1));
  let G = mix(mix(29, 10, g), 248, clamp(wa + barA * (1 - wa), 0, 1));
  let B = mix(mix(62, 19, g), 244, clamp(wa + barA * (1 - wa), 0, 1));
  // re-apply gradient/glow base for correct blending
  let br2 = mix(34, 9, g);
  let bg2 = mix(29, 10, g);
  let bb2 = mix(62, 19, g);
  br2 = mix(br2, 111, glow);
  bg2 = mix(bg2, 92, glow);
  bb2 = mix(bb2, 255, glow);
  br2 += 255 * rim;
  bg2 += 255 * rim;
  bb2 += 255 * rim;
  const ink = clamp(wa + barA * (1 - wa), 0, 1);
  R = mix(br2, 251, ink);
  G = mix(bg2, 249, ink);
  B = mix(bb2, 245, ink);
  return [clamp(R, 0, 255), clamp(G, 0, 255), clamp(B, 0, 255), 255 * tileA];
}

function render(size) {
  const unit = size / 32;
  const small = size <= 24;
  const ss = 4;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const dx = (x + (sx + 0.5) / ss) / unit;
          const dy = (y + (sy + 0.5) / ss) / unit;
          const c = shade(dx, dy, size, unit, small);
          // premultiplied accumulation
          r += c[0] * c[3];
          g += c[1] * c[3];
          b += c[2] * c[3];
          a += c[3];
        }
      }
      const n = ss * ss;
      const i = (y * size + x) * 4;
      out[i] = a > 0 ? Math.round(r / a) : 0;
      out[i + 1] = a > 0 ? Math.round(g / a) : 0;
      out[i + 2] = a > 0 ? Math.round(b / a) : 0;
      out[i + 3] = Math.round(a / n);
    }
  }
  return out;
}

/* ---------------------------- PNG encoding ---------------------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ----------------------- ICO (BMP DIB) encoding ------------------------ */

function encodeDib(size, rgba) {
  // BITMAPINFOHEADER (40) + bottom-up BGRA + AND mask (1bpp, rows padded to 32 bits)
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // height * 2 (XOR + AND)
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16); // BI_RGB
  header.writeUInt32LE(size * size * 4, 20);
  header.writeInt32LE(0, 24);
  header.writeInt32LE(0, 28);
  header.writeUInt32LE(0, 32);
  header.writeUInt32LE(0, 36);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const srcRow = y * size * 4;
    const dstRow = (size - 1 - y) * size * 4;
    for (let x = 0; x < size; x += 1) {
      const s = srcRow + x * 4;
      const d = dstRow + x * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
    }
  }
  const maskRow = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const alpha = rgba[((size - 1 - y) * size + x) * 4 + 3];
      if (alpha === 0) mask[y * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const entries = SIZES.map((size) => {
  const rgba = render(size);
  const png = encodePng(size, rgba);
  const dib = encodeDib(size, rgba);
  return { size, rgba, png, dib };
});

// .ico: PNG-compressed for 256, DIB for the rest (classic, max compatibility)
const icoImages = entries.map((e) => (e.size >= 256 ? e.png : e.dib));
const header = Buffer.alloc(6 + 16 * entries.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(entries.length, 4);
let offset = header.length;
entries.forEach((e, i) => {
  const base = 6 + i * 16;
  header[base] = e.size >= 256 ? 0 : e.size;
  header[base + 1] = e.size >= 256 ? 0 : e.size;
  header[base + 2] = 0;
  header[base + 3] = 0;
  header.writeUInt16LE(1, base + 4);
  header.writeUInt16LE(32, base + 6);
  header.writeUInt32LE(icoImages[i].length, base + 8);
  header.writeUInt32LE(offset, base + 12);
  offset += icoImages[i].length;
});
const ico = Buffer.concat([header, ...icoImages]);
fs.writeFileSync(path.join(OUT_DIR, 'lumen.ico'), ico);

// preview sheet + standalone pngs (for README / verification)
const big = entries[entries.length - 1];
fs.writeFileSync(path.join(OUT_DIR, 'lumen-256.png'), big.png);
console.log('lumen.ico', ico.length, 'bytes; sizes:', SIZES.join(','));
