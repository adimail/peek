// Meshes, point clouds, tool paths and molecules.
import {OBJLoader} from "three/addons/loaders/OBJLoader.js";
import {PCDLoader} from "three/addons/loaders/PCDLoader.js";
import {PLYLoader} from "three/addons/loaders/PLYLoader.js";
import {STLLoader} from "three/addons/loaders/STLLoader.js";
import {VTKLoader} from "three/addons/loaders/VTKLoader.js";
import createLazPerf from "laz-perf/lib/worker/laz-perf.js";
import {load, note, serve, wasm} from "./common.js";
import {bounds, centred, paint, smooth} from "./mesh.js";
import {molecule} from "./molecule.js";
import {toolpath} from "./toolpath.js";

const MOST_POINTS = 6_000_000; // more than there are pixels to show them
const text = b => new TextDecoder().decode(b);
const attribute = (g, name) => {
  const a = g.attributes[name];
  if (!a) return undefined;
  if (!a.isInterleavedBufferAttribute) return a.array;
  const out = new Float32Array(a.count * a.itemSize);
  for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) out[i * a.itemSize + k] = a.getComponent(i, k);
  return out;
};
/** What is worth sending of a three.js geometry. */
function plain(g, more = {}) {
  const mesh = {position: attribute(g, "position"), normal: attribute(g, "normal"), color: attribute(g, "color"), index: g.index?.array, ...more};
  if (!mesh.position?.length) throw new Error("it has no geometry");
  return mesh;
}

function stl(buffer) {
  const v = new DataView(buffer), count = buffer.byteLength > 84 ? v.getUint32(80, true) : 0;
  const header = text(buffer.slice(0, 80));
  if (84 + count * 50 !== buffer.byteLength || header.includes("COLOR=")) return {meshes: [plain(new STLLoader().parse(buffer), {flat: true})]};
  // The usual kind: 50 bytes for each triangle, of which 36 are its corners. Their
  // directions are left out, as files often have them wrong. The graphics card knows better.
  const from = new Uint16Array(buffer, 84), to = new Uint16Array(count * 18);
  for (let i = 0, a = 6, b = 0; i < count; i++, a += 25) for (let k = 0; k < 18; k++) to[b++] = from[a + k];
  return {meshes: [{position: new Float32Array(to.buffer), flat: true}]};
}

function ply(buffer) {
  const loader = new PLYLoader(), splat = text(buffer.slice(0, 4096)).includes("f_dc_0");
  if (splat) loader.setCustomPropertyNameMapping({dc: ["f_dc_0", "f_dc_1", "f_dc_2"]});
  const g = loader.parse(buffer);
  if (splat) return {meshes: [{position: attribute(g, "position"), points: true, color: Uint8Array.from(four(attribute(g, "dc"), c => 0.5 + 0.2821 * c))}]};
  if (!g.index) return {meshes: [plain(g, {points: true, normal: undefined})]};
  if (!g.attributes.normal) g.computeVertexNormals();
  return {meshes: [plain(g)]};
}
const four = (values, as) => {
  const out = new Uint8Array(values.length / 3 * 4).fill(255);
  for (let i = 0, o = 0; i < values.length; i += 3, o += 4) out.set(paint(as(values[i]), as(values[i + 1]), as(values[i + 2])), o);
  return out;
};

function splat(buffer) {
  const count = Math.floor(buffer.byteLength / 32), floats = new Float32Array(buffer, 0, count * 8), bytes = new Uint8Array(buffer);
  const position = new Float32Array(count * 3), rgb = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) {
    position[i * 3 + k] = floats[i * 8 + k];
    rgb[i * 3 + k] = bytes[i * 32 + 24 + k] / 255;
  }
  return {meshes: [{position, color: four(rgb, c => c), points: true}], up: "-y"};
}

function obj(buffer) {
  const source = text(buffer), materials = source.match(/^mtllib\s+(.+)$/m)?.[1].trim(), meshes = [];
  new OBJLoader().parse(source).traverse(o => {
    if (!o.geometry) return;
    meshes.push(plain(o.geometry, {uv: attribute(o.geometry, "uv"), groups: o.geometry.groups.map(({start, count, materialIndex}) => ({start, count, materialIndex})),
      names: [].concat(o.material).map(m => m.name), lines: !!o.isLineSegments, points: !!o.isPoints}));
  });
  if (!meshes.length) throw new Error("it has no geometry");
  return {meshes, materials, up: "y"};
}

function off(buffer) {
  const words = text(buffer).replace(/#.*/g, "").split(/\s+/).filter(Boolean), colored = /^C/.test(words[0]);
  let at = /OFF$/i.test(words[0]) ? 1 : 0;
  const [vertices, faces] = [+words[at], +words[at + 1]];
  at += 3;
  if (!(vertices > 0 && faces >= 0)) throw new Error("it is not a mesh");
  const position = new Float32Array(vertices * 3), index = [];
  for (let i = 0; i < vertices; i++, at += colored ? 7 : 3) for (let k = 0; k < 3; k++) position[i * 3 + k] = +words[at + k];
  // Faces may be followed by a colour, up to the end of their line. Counting lines tells them apart.
  const lines = text(buffer).split("\n").map(l => l.replace(/#.*/, "").trim()).filter(Boolean).slice(-faces);
  for (const line of lines) {
    const [n, ...v] = line.split(/\s+/).map(Number);
    for (let k = 2; k < n; k++) index.push(v[0], v[k - 1], v[k]);
  }
  const mesh = {position, index: Uint32Array.from(index), normal: new Float32Array(vertices * 3)};
  smooth(position, mesh.normal, mesh.index);
  return {meshes: [mesh]};
}

function xyz(buffer) {
  const source = text(buffer);
  if (/^\s*\d+\s*\r?\n.*\r?\n\s*[A-Z][a-z]?\d*\s+-?[\d.]/.test(source)) return molecule("xyz", source);
  const position = [], color = [];
  for (const line of source.split("\n")) {
    const p = line.trim().split(/[\s,;]+/).map(Number);
    if (p.length < 3 || p.slice(0, 3).some(Number.isNaN)) continue;
    position.push(p[0], p[1], p[2]);
    const rgb = p.length >= 7 ? p.slice(4, 7) : p.length === 6 ? p.slice(3, 6) : null;
    if (rgb) color.push(...rgb);
  }
  if (!position.length) throw new Error("it has no points");
  const scale = color.some(c => c > 1) ? 255 : 1;
  return {meshes: [{position: centred(position), points: true, color: color.length === position.length ? four(color, c => c / scale) : undefined}]};
}

/** Laser scans. LAZ is the same, packed. */
async function las(buffer, decoder) {
  const v = new DataView(buffer);
  if (v.getUint32(0, true) !== 0x4653414c) throw new Error("it is not a laser scan");
  const packed = v.getUint8(104) & 0x80, format = v.getUint8(104) & 0x3f, size = v.getUint16(105, true), start = v.getUint32(96, true);
  const count = (v.getUint8(25) >= 4 && Number(v.getBigUint64(247, true))) || v.getUint32(107, true);
  const step = Math.max(1, Math.ceil(count / MOST_POINTS)), shown = Math.ceil(count / step);
  const scale = [131, 139, 147].map(o => v.getFloat64(o, true));
  const colors = {2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30}[format];
  const position = new Float32Array(shown * 3), rgb = colors ? new Float32Array(shown * 3) : null;
  const origin = [v.getFloat64(187, true), v.getFloat64(203, true), v.getFloat64(219, true)]; // the lowest corner
  const shift = [155, 163, 171].map((o, k) => v.getFloat64(o, true) - origin[k]);
  let top = 0;
  const take = (view, at, i) => {
    for (let k = 0; k < 3; k++) position[i * 3 + k] = view.getInt32(at + k * 4, true) * scale[k] + shift[k];
    if (rgb) for (let k = 0; k < 3; k++) { const c = view.getUint16(at + colors + k * 2, true); rgb[i * 3 + k] = c; if (c > top) top = c; }
  };
  if (packed) {
    const lib = await createLazPerf({instantiateWasm: wasm(decoder)});
    const file = lib._malloc(buffer.byteLength), point = lib._malloc(size), zip = new lib.LASZip();
    lib.HEAPU8.set(new Uint8Array(buffer), file);
    zip.open(file, buffer.byteLength);
    for (let i = 0; i < count; i++) {
      zip.getPoint(point);
      if (i % step === 0) take(new DataView(lib.HEAPU8.buffer), point, i / step);
      if (i % 1_000_000 === 999_999) note(`Unpacking points ${Math.round(i / count * 100)}%`);
    }
  } else for (let i = 0; i < shown; i++) take(v, start + i * step * size, i);
  let color;
  if (rgb && top) color = four(rgb, c => c / (top > 255 ? 65535 : 255));
  else color = heights(position);
  const facts = [`${count.toLocaleString()} points${step > 1 ? `, every ${step}th shown` : ""}`];
  return {meshes: [{position, color, points: true}], unit: "", facts};
}

/** Colours from low to high, for scans without any. */
function heights(position) {
  const [, , low, , , high] = bounds(position), out = new Uint8Array(position.length / 3 * 4).fill(255);
  for (let i = 0, o = 0; i < position.length; i += 3, o += 4) {
    const t = (position[i + 2] - low) / (high - low || 1);
    out.set(paint(0.15 + 0.8 * t, 0.45 + 0.4 * Math.sin(t * 3), 0.75 - 0.55 * t), o);
  }
  return out;
}

const parsers = {
  stl, ply, obj, off, xyz, splat, pts: xyz, asc: xyz, las, laz: las,
  vtk: b => { const g = new VTKLoader().parse(b); if (!g.attributes.normal) g.computeVertexNormals(); return {meshes: [plain(g)]}; },
  pcd: b => ({meshes: [plain(new PCDLoader().parse(b).geometry, {points: true, normal: undefined})]}),
  gcode: b => toolpath(text(b)),
  molecule: (b, _, ext) => molecule(ext, text(b)),
};
const same = {gco: "gcode", g: "gcode", nc: "gcode", cnc: "gcode", ngc: "gcode", tap: "gcode", pdb: "molecule", ent: "molecule", mol: "molecule", sdf: "molecule", cif: "molecule", mmcif: "molecule"};

serve(async ({src, ext, decoder}) => {
  const buffer = await load(src, "Loading model");
  note("Preparing the model");
  const model = await parsers[same[ext] ?? ext](buffer, decoder, ext);
  for (const mesh of model.meshes) mesh.box = bounds(mesh.position);
  return {up: "z", facts: [], ...model};
});
