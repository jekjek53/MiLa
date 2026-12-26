// Декодирование PNG скриншотов канваса без внешних зависимостей: приёмке рта
// нужна яркость пикселей, а не только размер файла.
import { readFileSync } from "node:fs";
import zlib from "node:zlib";

export function decodePNG(file) {
  const b = readFileSync(file);
  // 8-байтная сигнатура, затем чанки: [len:4][type:4][data:len][crc:4]
  if (b.length < 24 || b[0] !== 0x89 || b.toString("latin1", 12, 16) !== "IHDR") {
    throw new Error(`не PNG: первые байты ${[...b.subarray(0, 8)].map((x) => x.toString(16)).join(" ")}`);
  }
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), bd = b[24], ct = b[25];
  if (b[26] !== 0) throw new Error(`PNG с interlace (${b[26]}) не поддерживается`);
  const chan = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
  if (!chan || bd !== 8) throw new Error(`PNG bd=${bd} ct=${ct} не поддерживается`);
  const idat = [];
  let p = 8, end = b.length;
  while (p + 8 <= end) {
    const len = b.readUInt32BE(p), type = b.toString("latin1", p + 4, p + 8);
    if (type === "IDAT") idat.push(b.subarray(p + 8, p + 8 + len));
    else if (type === "IEND") break;
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const ch = chan;
  const rgb = Buffer.alloc(w * h * 3), alpha = Buffer.alloc(w * h);
  const prev = Buffer.alloc(w * ch);
  let q = 0;
  for (let y = 0; y < h; y++) {
    const ft = raw[q++], line = raw.subarray(q, q + w * ch); q += w * ch;
    for (let i = 0; i < line.length; i++) {
      const a = i >= ch ? line[i - ch] : 0, bb = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let v = line[i];
      if (ft === 1) v += a; else if (ft === 2) v += bb; else if (ft === 3) v += (a + bb) >> 1;
      else if (ft === 4) { const pp = a + bb - c, pa = Math.abs(pp - a), pb = Math.abs(pp - bb), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? bb : c; }
      line[i] = v & 255;
    }
    line.copy(prev);
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      rgb[o] = line[x * ch]; rgb[o + 1] = line[x * ch + 1]; rgb[o + 2] = line[x * ch + 2];
      alpha[y * w + x] = ch === 6 ? line[x * ch + 3] : 255;
    }
  }
  return { w, h, rgb, alpha };
}

/** Светимость прямоугольника канваса в нормированных координатах лица. */
export function lumStats(file, nx, ny, nw, nh) {
  const { w, h, rgb, alpha } = decodePNG(file);
  const x0 = Math.max(0, Math.round(nx * w)), y0 = Math.max(0, Math.round(ny * h));
  const x1 = Math.min(w, Math.round((nx + nw) * w)), y1 = Math.min(h, Math.round((ny + nh) * h));
  let n = 0, sum = 0, dark = 0, bright = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const k = y * w + x;
      if (alpha[k] < 30) continue;
      const i = k * 3;
      const l = rgb[i] * 0.2126 + rgb[i + 1] * 0.7152 + rgb[i + 2] * 0.0722;
      n++; sum += l;
      if (l < 45) dark++;
      if (l > 150) bright++;
    }
  if (!n) return null;
  return { mean: +(sum / n).toFixed(1), dark: +((100 * dark) / n).toFixed(1), bright: +((100 * bright) / n).toFixed(1), px: n };
}

/** Яркость прямоугольника канваса (нормированные координаты лица). */
export function groupStats(file, box) {
  const [nx, ny, nw, nh] = box;
  const { w, h, rgb } = decodePNG(file);
  const x0 = Math.max(0, Math.round(nx * w)), y0 = Math.max(0, Math.round(ny * h));
  const x1 = Math.min(w, Math.round((nx + nw) * w)), y1 = Math.min(h, Math.round((ny + nh) * h));
  let n = 0, sum = 0, dark = 0, bright = 0;
  const lum = [];
  for (let py = y0; py < y1; py++)
    for (let px = x0; px < x1; px++) {
      const i = (py * w + px) * 3;
      const l = rgb[i] * 0.2126 + rgb[i + 1] * 0.7152 + rgb[i + 2] * 0.0722;
      n++; sum += l;
      lum.push(l);
      if (l < 45) dark++;
      if (l > 150) bright++;
    }
  if (!n) return null;
  // p95 — «самое светлое, что есть в боксе»: зубной ряд занимает несколько
  // процентов площади, поэтому средняя его не видит, а перцентиль видит
  lum.sort((a, b) => a - b);
  return { px: n, mean: +(sum / n).toFixed(1), dark: +((100 * dark) / n).toFixed(1), bright: +((100 * bright) / n).toFixed(1), p95: +lum[Math.min(lum.length - 1, Math.floor(lum.length * 0.95))].toFixed(1) };
}
