// Pictures that browsers do not know: photos from phones and cameras, Photoshop, print, games, science.
import openjpeg from "@cornerstonejs/codec-openjpeg/decodewasmjs";
import jxl from "@jsquash/jxl/codec/dec/jxl_dec.js";
import libheif from "libheif-js/libheif-wasm/libheif.js";
import {DDSLoader} from "three/addons/loaders/DDSLoader.js";
import {EXRLoader} from "three/addons/loaders/EXRLoader.js";
import {HDRLoader} from "three/addons/loaders/HDRLoader.js";
import {inflateSync} from "three/addons/libs/fflate.module.js";
import UTIF from "three/addons/libs/utif.module.js";
import {load, note, serve, wasm} from "./common.js";
import {dicom} from "./dicom.js";
import {icns, pcx, pnm, psd, qoi, tga, xbm} from "./pixels.js";

const MOST = 8192; // pixels on a side; more than that is more than most graphics cards hold
const quiet = {print: () => {}, printErr: () => {}};

/** {width, height, data: RGBA} as something a canvas can show without copying. */
async function bitmap({width, height, data, note}) {
  if (!(width > 0 && height > 0) || data.length < width * height * 4) throw new Error("it is damaged");
  const pixels = new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, width * height * 4), width, height);
  const scale = Math.min(1, MOST / Math.max(width, height));
  const small = scale < 1 ? {resizeWidth: Math.round(width * scale), resizeHeight: Math.round(height * scale), resizeQuality: "medium"} : {};
  return {width, height, note, bitmap: await createImageBitmap(pixels, small)};
}

/** Light that can be brighter than a screen: keeps detail in both ends, like an eye does. */
function toned({width, height, data}, channels, flip) {
  const light = [], step = Math.max(1, Math.floor(width * height / 20_000)) * channels, out = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += step) light.push(0.2126 * data[i] + 0.7152 * data[i + (channels > 2 ? 1 : 0)] + 0.0722 * data[i + (channels > 2 ? 2 : 0)]);
  light.sort((a, b) => a - b);
  const gain = 0.5 / (light[light.length >> 1] || 0.5);
  const curve = v => { const x = Math.max(0, v * gain * 0.6), y = x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14); return 255 * Math.min(1, y) ** (1 / 2.2); };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = ((flip ? height - 1 - y : y) * width + x) * channels, o = (y * width + x) * 4;
    for (let k = 0; k < 3; k++) out[o + k] = curve(data[i + (channels > 2 ? k : 0)]);
    out[o + 3] = 255;
  }
  return {width, height, data: out};
}

/** Textures for games are packed for the graphics card, so that is what unpacks them. */
function texture(buffer) {
  const {width, height, mipmaps: [{data}], format, isCubemap} = new DDSLoader().parse(buffer, false);
  const canvas = new OffscreenCanvas(width, height), gl = canvas.getContext("webgl2", {premultipliedAlpha: false});
  const names = {33776: ["s3tc", 0x83f0], 33777: ["s3tc", 0x83f1], 33778: ["s3tc", 0x83f2], 33779: ["s3tc", 0x83f3], 36492: ["bptc", 0x8e8c], 36494: ["bptc", 0x8e8e], 36495: ["bptc", 0x8e8f],
    36283: ["rgtc", 0x8dbb], 36284: ["rgtc", 0x8dbc], 36285: ["rgtc", 0x8dbd], 36286: ["rgtc", 0x8dbe], 36196: ["etc1", 0x8d64]};
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
  const [extension, code] = names[format] ?? [];
  if (code) {
    if (!gl.getExtension({s3tc: "WEBGL_compressed_texture_s3tc", bptc: "EXT_texture_compression_bptc", rgtc: "EXT_texture_compression_rgtc", etc1: "WEBGL_compressed_texture_etc1"}[extension])) throw new Error("this graphics card cannot read it");
    gl.compressedTexImage2D(gl.TEXTURE_2D, 0, code, width, height, 0, data);
  } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, "#version 300 es\nout vec2 p;void main(){p=vec2(gl_VertexID&1,gl_VertexID>>1)*2.;gl_Position=vec4(p*2.-1.,0,1);p.y=1.-p.y;}"],
    [gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;uniform sampler2D t;in vec2 p;out vec4 c;void main(){c=texture(t,p);}"]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader);
  }
  gl.linkProgram(program); gl.useProgram(program);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (gl.getError()) throw new Error("this graphics card cannot read it");
  return {width, height, bitmap: canvas.transferToImageBitmap(), note: isCubemap ? "First side of a cube" : ""};
}

async function heif(buffer, {heif: url}) {
  const lib = libheif({wasmBinary: await (await fetch(url)).arrayBuffer(), ...quiet}); // this one cannot wait for its decoder
  const images = new lib.HeifDecoder().decode(new Uint8Array(buffer));
  if (!images.length) throw new Error("it holds no picture");
  return {pages: images.length, page: async n => {
    const image = images[n], width = image.get_width(), height = image.get_height();
    const pixels = await new Promise((done, no) => image.display({width, height, data: new Uint8ClampedArray(width * height * 4)}, d => d ? done(d) : no(new Error("it uses a kind of compression that is not known here"))));
    return {width, height, data: pixels.data};
  }};
}

async function jpeg2000(buffer, {jp2: url}) {
  const lib = await openjpeg({instantiateWasm: wasm(url), ...quiet}), decoder = new lib.J2KDecoder();
  decoder.getEncodedBuffer(buffer.byteLength).set(new Uint8Array(buffer));
  decoder.decode();
  const {width, height, bitsPerSample, componentCount: n, isSigned} = decoder.getFrameInfo(), raw = decoder.getDecodedBuffer();
  const wide = bitsPerSample > 8, from = wide ? new (isSigned ? Int16Array : Uint16Array)(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)) : raw;
  const out = new Uint8Array(width * height * 4), shift = isSigned ? 2 ** (bitsPerSample - 1) : 0, scale = 255 / (2 ** bitsPerSample - 1);
  for (let i = 0; i < width * height; i++) {
    for (let k = 0; k < 3; k++) out[i * 4 + k] = (from[i * n + (n > 2 ? k : 0)] + shift) * scale;
    out[i * 4 + 3] = n === 4 || n === 2 ? (from[i * n + n - 1] + shift) * scale : 255;
  }
  return {width, height, data: out};
}

UTIF._inflateRaw = bytes => inflateSync(bytes); // faster than its own, and gives up nothing halfway
function tiff(buffer) {
  globalThis.window ??= globalThis; // it looks there for something that it can do without
  const all = UTIF.decode(buffer).filter(f => f.t256 && f.t257);
  if (!all.length) throw new Error("it holds no picture");
  // Small copies and masks of a page are in there too. They are not pages.
  const pages = all.filter(f => !((f.t254?.[0] ?? 0) & 5));
  const shown = pages.length ? pages : all;
  return {pages: shown.length, page: n => {
    const f = shown[n];
    UTIF.decodeImage(buffer, f, all);
    const {width, height} = f, bits = f.t258?.[0] ?? 1, channels = f.t277?.[0] ?? 1, kind = f.t339?.[0] ?? 1;
    if (!(bits > 8 && (channels === 1 || kind === 3))) return {width, height, data: UTIF.toRGBA8(f)};
    // Heights, X-rays and the like: spread what is there from black to white.
    const {data} = f, v = new DataView(data.buffer, data.byteOffset, data.byteLength), little = f.isLE ?? true;
    const read = bits === 16 ? (kind === 2 ? i => v.getInt16(i * 2, little) : i => v.getUint16(i * 2, little)) : bits === 64 ? i => v.getFloat64(i * 8, little)
      : kind === 3 ? i => v.getFloat32(i * 4, little) : kind === 2 ? i => v.getInt32(i * 4, little) : i => v.getUint32(i * 4, little);
    return spread(width, height, channels, read, +(f.t42113?.[0] ?? NaN));
  }};
}

export function spread(width, height, channels, read, nothing = NaN) {
  const sample = [], total = width * height * channels, step = Math.max(1, Math.floor(total / 50_000));
  for (let i = 0; i < total; i += step) { const x = read(i); if (Number.isFinite(x) && x !== nothing && Math.abs(x) < 1e30) sample.push(x); }
  sample.sort((a, b) => a - b);
  const low = sample[Math.floor(sample.length * 0.005)] ?? 0, high = sample[Math.ceil(sample.length * 0.995) - 1] ?? 1, out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const x = read(i * channels), known = Number.isFinite(x) && x !== nothing && Math.abs(x) < 1e30;
    for (let k = 0; k < 3; k++) out[i * 4 + k] = Math.min(255, Math.max(0, (read(i * channels + (channels > 2 ? k : 0)) - low) / (high - low || 1) * 255));
    out[i * 4 + 3] = known ? 255 : 0;
  }
  const n = x => +x.toPrecision(4);
  return {width, height, data: out, note: `Values ${n(sample[0])} to ${n(sample.at(-1))}`};
}

const decoders = {
  heic: heif, jp2: jpeg2000, tif: tiff, psd, tga, pnm, pcx, qoi, icns, xbm, dds: texture,
  dcm: (b, urls) => dicom(b, {spread, jpeg2000: part => jpeg2000(part, urls)}),
  jxl: async (b, {jxl: url}) => { const out = (await jxl({instantiateWasm: wasm(url), ...quiet})).decode(b); if (!out) throw new Error("it is damaged"); return out; },
  hdr: b => { const t = new HDRLoader().parse(b); return toned({...t, data: floats(t)}, 4); },
  exr: b => { const t = new EXRLoader().parse(b); return toned({...t, data: floats(t)}, t.data.length / t.width / t.height, true); },
};
/** Half-precision numbers, as plain ones. */
function floats({data}) {
  if (!(data instanceof Uint16Array)) return data;
  const table = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) { const e = h >> 10 & 31, m = h & 1023, v = e === 0 ? m * 2 ** -24 : e === 31 ? 65504 : (1 + m / 1024) * 2 ** (e - 15); table[h] = h >> 15 ? -v : v; }
  return Float32Array.from(data, h => table[h]);
}

const same = {heif: "heic", hif: "heic", heics: "heic", tiff: "tif", gtiff: "tif", psb: "psd", j2k: "jp2", jpf: "jp2", jpx: "jp2", j2c: "jp2", jpc: "jp2", ppm: "pnm", pgm: "pnm", pbm: "pnm", pam: "pnm", pfm: "pnm",
  icb: "tga", vda: "tga", vst: "tga", dicom: "dcm", rgbe: "hdr", pic: "hdr", btf: "tif"};
let open = null;

serve(async ({src, ext, urls, page = 0}) => {
  if (!open) {
    const buffer = await load(src, "Loading picture");
    note("Reading the picture");
    const made = await decoders[same[ext] ?? ext](buffer, urls);
    open = made.page ? made : {pages: 1, page: () => made};
  }
  const picture = await open.page(page);
  return {pages: open.pages, page, ...(picture.bitmap ? picture : await bitmap(picture))};
});
