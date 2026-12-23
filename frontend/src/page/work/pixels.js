// Small picture formats, read by hand. Each returns {width, height, data: RGBA}.
const text = (b, from, to) => String.fromCharCode(...b.subarray(from, to));
const check = (ok, what = "it is damaged, or a kind that is not known here") => { if (!ok) throw new Error(what); };
const area = (width, height) => { check(width > 0 && height > 0 && width * height < 4e8, "its size makes no sense"); return new Uint8Array(width * height * 4).fill(255); };

/** The simplest packing: a count, then as many equal or different bytes. */
function packbits(from, at, end, to, o, stop) {
  while (at < end && o < stop) {
    const n = from[at++];
    if (n < 128) { for (let i = 0; i <= n && o < stop; i++) to[o++] = from[at++]; }
    else if (n > 128) { const v = from[at++]; for (let i = 0; i < 257 - n && o < stop; i++) to[o++] = v; }
  }
}

/** The finished picture that Photoshop keeps next to the layers. */
export function psd(buffer) {
  const b = new Uint8Array(buffer), v = new DataView(buffer);
  check(text(b, 0, 4) === "8BPS", "it is not a Photoshop file");
  const big = v.getUint16(4) === 2, channels = v.getUint16(12), height = v.getUint32(14), width = v.getUint32(18), depth = v.getUint16(22), mode = v.getUint16(24);
  let at = 26;
  const palette = at + 4;
  at += 4 + v.getUint32(at);
  const resources = at + 4;
  at += 4 + v.getUint32(at);
  const layers = at + (big ? 8 : 4), size = big ? Number(v.getBigUint64(at)) : v.getUint32(at);
  const count = size > 6 ? v.getInt16(layers + (big ? 8 : 4)) : 0;
  at = layers + size;
  const packing = v.getUint16(at);
  at += 2;
  const needed = {0: 1, 1: 1, 2: 1, 3: 3, 4: 4, 8: 1, 9: 3}[mode] ?? 1, clear = count < 0 && channels > needed && [1, 3].includes(mode);
  const planes = needed + clear, row = depth === 1 ? width + 7 >> 3 : width * depth / 8, out = area(width, height), one = new Uint8Array(row * height), all = [];
  check(channels >= planes && packing < 2);
  let table = at, body = at + (packing ? channels * height * (big ? 4 : 2) : 0);
  for (let c = 0; c < planes; c++) {
    if (packing) for (let y = 0; y < height; y++) {
      const n = big ? v.getUint32(table) : v.getUint16(table);
      table += big ? 4 : 2;
      packbits(b, body, body + n, one, y * row, (y + 1) * row);
      body += n;
    } else { one.set(b.subarray(body, body + one.length)); body += one.length; }
    const plane = all[c] = new Uint8Array(width * height), w = new DataView(one.buffer);
    if (depth === 8) plane.set(one);
    else for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++)
      plane[i] = depth === 16 ? one[i * 2] : depth === 1 ? (one[y * row + (x >> 3)] >> 7 - (x & 7) & 1 ? 0 : 255)
        : 255 * Math.min(1, Math.max(0, w.getFloat32(i * 4))) ** (c < needed ? 1 / 2.2 : 1);
  }
  const [r, g, bl, k] = all;
  for (let i = 0, o = 0; i < width * height; i++, o += 4) {
    if (mode === 2) { out[o] = b[palette + r[i]]; out[o + 1] = b[palette + 256 + r[i]]; out[o + 2] = b[palette + 512 + r[i]]; }
    else if (mode === 4) { const w = k[i] / 255; out[o] = r[i] * w; out[o + 1] = g[i] * w; out[o + 2] = bl[i] * w; }
    else if (mode === 9) lab(r[i] / 2.55, g[i] - 128, bl[i] - 128, out, o);
    else if (needed === 3) { out[o] = r[i]; out[o + 1] = g[i]; out[o + 2] = bl[i]; }
    else out[o] = out[o + 1] = out[o + 2] = r[i];
    if (clear) { // it was laid on white, which has to come off again
      const a = out[o + 3] = all[needed][i];
      if (a && a < 255) for (let j = 0; j < 3; j++) out[o + j] = Math.max(0, (out[o + j] - 255 + a) * 255 / a);
    }
  }
  void resources;
  return {width, height, data: out, note: count ? `${Math.abs(count)} layers` : ""};
}

function lab(L, a, b, out, o) {
  const f = (L + 16) / 116, g = t => t > 0.2069 ? t ** 3 : (t - 0.1379) / 7.787, x = 0.9642 * g(f + a / 500), y = g(f), z = 0.8249 * g(f - b / 200);
  const rgb = [3.1339 * x - 1.6169 * y - 0.4906 * z, -0.9788 * x + 1.9161 * y + 0.0335 * z, 0.0719 * x - 0.229 * y + 1.4052 * z];
  rgb.forEach((c, i) => { out[o + i] = 255 * (c <= 0.0031 ? 12.92 * Math.max(0, c) : 1.055 * Math.min(1, c) ** (1 / 2.4) - 0.055); });
}

export function tga(buffer) {
  const b = new Uint8Array(buffer), v = new DataView(buffer), kind = b[2], width = v.getUint16(12, true), height = v.getUint16(14, true), bits = b[16], out = area(width, height);
  check([1, 2, 3, 9, 10, 11].includes(kind));
  const colors = v.getUint16(5, true), entry = b[7] >> 3, palette = 18 + b[0], step = bits >> 3;
  let at = palette + (b[1] ? colors * entry : 0), run = 0, same = false, pixel = at;
  const put = (from, n, o) => {
    if (n === 2) { const c = v.getUint16(from, true); out[o] = (c >> 10 & 31) * 8.226; out[o + 1] = (c >> 5 & 31) * 8.226; out[o + 2] = (c & 31) * 8.226; }
    else if (n === 1) out[o] = out[o + 1] = out[o + 2] = b[from];
    else { out[o] = b[from + 2]; out[o + 1] = b[from + 1]; out[o + 2] = b[from]; if (n === 4) out[o + 3] = b[from + 3]; }
  };
  for (let i = 0; i < width * height; i++) {
    if (kind > 8 && run-- === 0) { run = b[at] & 127; same = b[at++] > 127; pixel = at; at += step; }
    else if (kind <= 8 || !same) { pixel = at; at += step; }
    const x = i % width, y = Math.floor(i / width), o = ((b[17] & 32 ? y : height - 1 - y) * width + (b[17] & 16 ? width - 1 - x : x)) * 4;
    if (kind % 8 === 1) put(palette + b[pixel] * entry, entry, o); else put(pixel, step, o);
  }
  if (bits === 32) { let any = false; for (let i = 3; i < out.length; i += 4) if (out[i]) { any = true; break; } if (!any) for (let i = 3; i < out.length; i += 4) out[i] = 255; }
  return {width, height, data: out};
}

/** PBM, PGM, PPM, PAM and PFM. */
export function pnm(buffer) {
  const b = new Uint8Array(buffer), kind = text(b, 0, 2);
  let at = 2;
  const word = () => {
    for (;;) { if (b[at] === 35) while (b[at] !== 10 && at < b.length) at++; else if (b[at] <= 32) at++; else break; }
    const from = at;
    while (b[at] > 32) at++;
    return text(b, from, at);
  };
  let width, height, top = 1, n = 1;
  if (kind === "P7") for (let k = word(); k !== "ENDHDR" && at < b.length; k = word()) { const x = word(); if (k === "WIDTH") width = +x; if (k === "HEIGHT") height = +x; if (k === "MAXVAL") top = +x; if (k === "DEPTH") n = +x; }
  else { [width, height] = [+word(), +word()]; if (!/P[14]/.test(kind)) top = +word(); n = /P[36F]/.test(kind) ? 3 : 1; }
  const out = area(width, height), v = new DataView(buffer), wide = top > 255;
  if (/P[123]/.test(kind)) { // written as text
    const read = kind === "P1" ? () => { while (b[at] !== 48 && b[at] !== 49 && at < b.length) at++; return 49 - b[at++]; } : () => +word();
    for (let i = 0; i < width * height; i++) { const c = [read()]; if (n === 3) c.push(read(), read()); for (let k = 0; k < 3; k++) out[i * 4 + k] = c[n === 3 ? k : 0] / top * 255; }
    return {width, height, data: out};
  }
  at++;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (kind === "P4") { out.fill(b[at + y * (width + 7 >> 3) + (x >> 3)] >> 7 - (x & 7) & 1 ? 0 : 255, i * 4, i * 4 + 3); continue; }
    if (/P[Ff]/.test(kind)) { for (let k = 0; k < 3; k++) out[((height - 1 - y) * width + x) * 4 + k] = 255 * Math.min(1, Math.max(0, v.getFloat32(at + (i * n + (n > 1 ? k : 0)) * 4, top < 0))) ** (1 / 2.2); continue; }
    const read = k => (wide ? v.getUint16(at + (i * n + k) * 2) : b[at + i * n + k]) / top * 255;
    for (let k = 0; k < 3; k++) out[i * 4 + k] = read(n > 2 ? k : 0);
    if (n === 2 || n === 4) out[i * 4 + 3] = read(n - 1);
  }
  return {width, height, data: out};
}

export function pcx(buffer) {
  const b = new Uint8Array(buffer), v = new DataView(buffer), bits = b[3], planes = b[65], row = v.getUint16(66, true);
  const width = v.getUint16(8, true) - v.getUint16(4, true) + 1, height = v.getUint16(10, true) - v.getUint16(6, true) + 1, out = area(width, height);
  const line = new Uint8Array(row * planes), palette = bits === 8 && planes === 1 ? b.subarray(b.length - 768) : b.subarray(16, 64);
  let at = 128;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < line.length;) { let n = 1, c = b[at++]; if (c > 191) { n = c & 63; c = b[at++]; } while (n-- && x < line.length) line[x++] = c; }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (bits === 8 && planes >= 3) { for (let k = 0; k < 3; k++) out[o + k] = line[x + row * k]; continue; }
      let c = 0;
      for (let p = 0; p < planes; p++) c |= (line[p * row + (x * bits >> 3)] >> 8 - bits - (x * bits & 7) & (1 << bits) - 1) << p * bits;
      if (bits === 1 && planes === 1) out.fill(c * 255, o, o + 3); else out.set(palette.subarray(c * 3, c * 3 + 3), o);
    }
  }
  return {width, height, data: out};
}

export function qoi(buffer) {
  const b = new Uint8Array(buffer), v = new DataView(buffer), width = v.getUint32(4), height = v.getUint32(8), out = area(width, height), seen = new Uint8Array(256);
  let [r, g, bl, a] = [0, 0, 0, 255], at = 14, run = 0;
  for (let o = 0; o < out.length; o += 4) {
    if (run) run--;
    else {
      const c = b[at++];
      if (c === 254) { [r, g, bl] = b.subarray(at, at += 3); }
      else if (c === 255) { [r, g, bl, a] = b.subarray(at, at += 4); }
      else if (c < 64) [r, g, bl, a] = seen.subarray(c * 4, c * 4 + 4);
      else if (c < 128) { r += (c >> 4 & 3) - 2; g += (c >> 2 & 3) - 2; bl += (c & 3) - 2; }
      else if (c < 192) { const n = (c & 63) - 32, d = b[at++]; r += n - 8 + (d >> 4); g += n; bl += n - 8 + (d & 15); }
      else run = c & 63;
      r &= 255; g &= 255; bl &= 255;
      seen.set([r, g, bl, a], (r * 3 + g * 5 + bl * 7 + a * 11) % 64 * 4);
    }
    out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = a;
  }
  return {width, height, data: out};
}

/** Icons of Mac programs. The largest is a PNG inside. */
export async function icns(buffer) {
  const b = new Uint8Array(buffer), v = new DataView(buffer), found = [];
  for (let at = 8; at + 8 < b.length;) {
    const n = v.getUint32(at + 4);
    if (b[at + 8] === 0x89 && b[at + 9] === 0x50) found.push(b.subarray(at + 8, at + n));
    at += Math.max(8, n);
  }
  check(found.length, "it only holds icons of an old kind");
  const bitmap = await createImageBitmap(new Blob([found.sort((a, c) => c.length - a.length)[0]], {type: "image/png"}));
  return {width: bitmap.width, height: bitmap.height, bitmap, note: found.length > 1 ? `Largest of ${found.length} sizes` : ""};
}

export function xbm(buffer) {
  const s = new TextDecoder().decode(buffer), width = +s.match(/_width\s+(\d+)/)?.[1], height = +s.match(/_height\s+(\d+)/)?.[1], out = area(width, height);
  const bytes = s.slice(s.indexOf("{")).match(/0x[\da-f]+/gi).map(Number), row = width + 7 >> 3;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (bytes[y * row + (x >> 3)] >> (x & 7) & 1) out.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  return {width, height, data: out};
}
