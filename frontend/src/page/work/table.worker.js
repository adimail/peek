// Tables and arrays: Parquet, Arrow, HDF5, NetCDF and MATLAB. The page asks for the rows on screen.
import {parquetMetadataAsync, parquetRead, parquetSchema} from "hyparquet";
import {compressors} from "hyparquet-compressors";
import {compressionRegistry, tableFromIPC} from "apache-arrow";
import * as hdf5 from "jsfive";
import {human, load, serve, slice} from "./common.js";

const BLOCK = 500, MOST_COLUMNS = 200, MOST = 700 << 20;
const plain = (k, v) => typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? `${human(v.length)} of data` : v;
function show(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(+v.toPrecision(8));
  if (typeof v === "string") return v.length > 300 ? v.slice(0, 300) + "…" : v;
  if (v instanceof Date) return isNaN(v) ? "Not a date" : v.toISOString().replace("T", " ").replace(/(\.000)?Z$/, "").replace(/ 00:00:00$/, "");
  if (v instanceof Uint8Array) return `${human(v.length)} of data`;
  if (typeof v === "object") { const s = JSON.stringify(v.toJSON?.() ?? v, plain) ?? ""; return s.length > 300 ? s.slice(0, 300) + "…" : s; }
  return String(v);
}

/** Parquet: only the parts of the file that hold the wanted rows are read. */
async function parquet({src, size}) {
  const recent = new Map();
  let held = 0;
  const file = {byteLength: size, slice: (from, to = size) => {
    if (from < 0) from += size;
    const key = `${from}-${to}`;
    if (recent.has(key)) return recent.get(key);
    const part = slice(src, from, to);
    recent.set(key, part);
    held += to - from;
    for (const [old] of recent) { if (held < 150e6 || old === key) break; const [a, b] = old.split("-"); held -= b - a; recent.delete(old); }
    return part;
  }};
  const metadata = await parquetMetadataAsync(file), all = parquetSchema(metadata).children.map(c => ({name: c.element.name, type: c.element.logical_type?.type?.toLowerCase() ?? c.element.type?.toLowerCase() ?? ""}));
  const columns = all.slice(0, MOST_COLUMNS), rows = Number(metadata.num_rows);
  const packing = metadata.row_groups[0]?.columns[0]?.meta_data?.codec;
  return {sets: [{name: "", rows, columns, note: `${metadata.row_groups.length} group${metadata.row_groups.length === 1 ? "" : "s"}${packing && packing !== "UNCOMPRESSED" ? `, ${packing.toLowerCase()}` : ""}${all.length > MOST_COLUMNS ? `, first ${MOST_COLUMNS} of ${all.length} columns` : ""}`,
    read: async (from, to) => new Promise((yes, no) => parquetRead({file, metadata, compressors, columns: columns.map(c => c.name), rowStart: from, rowEnd: to, useOffsetIndex: true, onComplete: yes}).catch(no))}]};
}

/** One block of LZ4, written after what is there already. */
function lz4(from, at, end, to, o) {
  while (at < end) {
    const token = from[at++];
    let n = token >> 4, more = n === 15 ? 255 : 0;
    while (more === 255) n += more = from[at++];
    to.set(from.subarray(at, at + n), o);
    at += n;
    o += n;
    if (at >= end) break;
    const back = from[at++] | from[at++] << 8;
    if (!back || back > o) throw new Error("it is damaged");
    n = token & 15;
    more = n === 15 ? 255 : 0;
    while (more === 255) n += more = from[at++];
    for (n += 4; n--; o++) to[o] = to[o - back];
  }
  return o;
}
compressionRegistry.set(0, {decode(b) { // LZ4 in frames
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), flags = b[4], blocks = [];
  let at = 7 + (flags & 8 ? 8 : 0) + (flags & 1 ? 4 : 0), room = 0;
  const most = [0, 0, 0, 0, 1 << 16, 1 << 18, 1 << 20, 1 << 22][b[5] >> 4 & 7] || 1 << 22;
  for (;;) { const n = v.getUint32(at, true), size = n & 0x7fffffff; at += 4; if (!n) break; blocks.push([at, size, n >>> 31]); room += most; at += size + (flags & 16 ? 4 : 0); }
  const out = new Uint8Array(flags & 8 ? Number(v.getBigUint64(6, true)) : room);
  let o = 0;
  for (const [from, size, raw] of blocks) if (raw) { out.set(b.subarray(from, from + size), o); o += size; } else o = lz4(b, from, from + size, out, o);
  return out.subarray(0, o);
}});
compressionRegistry.set(1, {decode: b => compressors.ZSTD(b).slice()});

async function arrow({src, size}) {
  if (size > MOST) throw new Error("it is too large to read at once");
  const buffer = await load(src), head = new TextDecoder().decode(new Uint8Array(buffer, 0, 4));
  if (head === "FEA1") throw new Error("it is an old kind of Feather file");
  const t = tableFromIPC(new Uint8Array(buffer)), columns = t.schema.fields.slice(0, MOST_COLUMNS).map(f => ({name: f.name, type: String(f.type).toLowerCase().replace(/<.*/, "")}));
  const read = columns.map((c, i) => { const list = t.getChildAt(i), days = /^date|^timestamp/.test(c.type); return at => { const v = list.get(at); return days && typeof v === "number" ? new Date(v) : v; }; });
  return {sets: [{name: "", rows: t.numRows, columns, note: `${t.batches.length} part${t.batches.length === 1 ? "" : "s"}`,
    read: (from, to) => Array.from({length: to - from}, (_, i) => read.map(r => r(from + i)))}]};
}

/** A block of numbers with any number of sides, as rows. values() is called when it is first looked at. */
function block(name, shape, type, values, note = "", turned = false) {
  const wide = shape.length > 1 ? shape.at(-1) : 1, rows = shape.length ? shape.slice(0, shape.length > 1 ? -1 : 1).reduce((a, b) => a * b, 1) : 1, across = Math.min(wide, MOST_COLUMNS);
  let data;
  const label = row => { const out = []; for (let k = shape.length - 2; k >= 0; k--) { out.unshift(row % shape[k]); row = Math.floor(row / shape[k]); } return out.join(", "); };
  return {name, rows, note: [shape.join(" × ") || "one value", type, note].filter(Boolean).join(", "), label: shape.length > 2 ? label : null,
    columns: Array.from({length: across}, (_, i) => ({name: wide > 1 ? String(i) : "value", type: ""})),
    read: async (from, to) => {
      data ??= await values();
      const at = typeof data === "string" || !(data?.length >= 0) ? () => data : turned ? (y, x) => data[x * rows + y] : (y, x) => data[y * wide + x];
      return Array.from({length: to - from}, (_, i) => Array.from({length: across}, (_, x) => at(from + i, x)));
    }};
}

const HTYPES = {f: "float", i: "int", u: "uint", S: "text", V: "text"};
async function hdf({src, size}) {
  if (size > MOST) throw new Error("it is too large to read at once");
  const buffer = await load(src), sets = [];
  const head = new Uint8Array(buffer, 0, 4);
  if (head[0] === 67 && head[1] === 68 && head[2] === 70) return netcdf(buffer);
  if (head[1] !== 72 || head[2] !== 68) throw new Error(head[0] === 14 ? "it is an old kind of HDF file" : "it is not an HDF5 file");
  const root = new hdf5.File(buffer);
  const walk = (group, path, depth) => {
    for (const key of group.keys) {
      if (sets.length > 2000 || depth > 20) return;
      let item;
      try { item = group.get(key); } catch { continue; } // of a kind that is not known here
      const name = path + key;
      if (item instanceof hdf5.Dataset) {
        let type = "", shape = [];
        try { shape = item.shape ?? []; type = typeof item.dtype === "string" ? item.dtype.replace(/^[<>|=]?([a-zA-Z])(\d*)$/, (_, k, n) => HTYPES[k] ? HTYPES[k] + (/[SV]/.test(k) ? "" : n * 8) : item.dtype) : "text"; } catch {}
        let units = "";
        try { units = item.attrs?.units ?? ""; } catch {}
        sets.push(block(name, shape, type, () => item.value, typeof units === "string" ? units.replace(/\0/g, "") : ""));
      } else if (item?.keys) walk(item, name + "/", depth + 1);
    }
  };
  walk(root, "", 0);
  if (!sets.length) throw new Error("it holds no data");
  return {sets};
}

/** The older NetCDF, from before it was built on HDF5. */
function netcdf(buffer) {
  const v = new DataView(buffer), kind = v.getUint8(3), names = new TextDecoder(), sizes = [0, 1, 1, 2, 4, 4, 8, 1, 2, 4, 8, 8];
  const types = ["", "int8", "text", "int16", "int32", "float32", "float64", "uint8", "uint16", "uint32", "int64", "uint64"];
  if (kind !== 1 && kind !== 2 && kind !== 5) throw new Error("it is of an unknown version");
  let at = 4;
  const u32 = () => { at += 4; return v.getUint32(at - 4); }, u64 = () => { at += 8; return Number(v.getBigUint64(at - 8)); }, count = kind === 5 ? u64 : u32;
  const name = () => { const n = count(), s = names.decode(new Uint8Array(buffer, at, n)); at += n + 3 & ~3; at = Math.ceil(at / 4) * 4; return s; };
  const getters = [null, p => v.getInt8(p), p => v.getUint8(p), p => v.getInt16(p), p => v.getInt32(p), p => v.getFloat32(p), p => v.getFloat64(p), p => v.getUint8(p), p => v.getUint16(p), p => v.getUint32(p), p => v.getBigInt64(p), p => v.getBigUint64(p)];
  const attributes = () => { u32(); const out = {}; for (let n = count(); n > 0; n--) { const key = name(), type = u32(), size = count(); if (type === 2) out[key] = names.decode(new Uint8Array(buffer, at, size)); at += Math.ceil(size * sizes[type] / 4) * 4; } return out; };
  const records = count(), dims = [];
  u32();
  for (let n = count(); n > 0; n--) dims.push({name: name(), size: count()});
  attributes();
  u32();
  const list = [];
  for (let n = count(); n > 0; n--) {
    const key = name(), sides = Array.from({length: count()}, () => count()), about = attributes(), type = u32(), size = count(), start = kind === 1 ? u32() : u64();
    list.push({key, sides, about, type, size, start, open: dims[sides[0]]?.size === 0});
  }
  const row = list.filter(x => x.open).reduce((n, x) => n + x.size, 0);
  return {sets: list.map(({key, sides, about, type, start, open}) => {
    const shape = sides.map((d, i) => i === 0 && open ? records : dims[d].size), inner = shape.slice(1).reduce((a, b) => a * b, 1);
    return block(key, shape, types[type], () => {
      const total = shape.reduce((a, b) => a * b, 1), out = new Array(Math.min(total, 2e7));
      for (let i = 0; i < out.length; i++) out[i] = getters[type](open ? start + Math.floor(i / inner) * row + i % inner * sizes[type] : start + i * sizes[type]);
      return type === 2 ? out.map(c => String.fromCharCode(c)) : out;
    }, about.units ?? "");
  })};
}

const MTYPES = [null, Int8Array, Uint8Array, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, null, Float64Array, null, null, BigInt64Array, BigUint64Array];
const CLASSES = ["", "cell", "struct", "object", "text", "sparse", "double", "single", "int8", "uint8", "int16", "uint16", "int32", "uint32", "int64", "uint64"];
async function matlab(job) {
  const buffer = await load(job.src), head = new TextDecoder().decode(new Uint8Array(buffer, 0, 20));
  if (!head.startsWith("MATLAB 5")) { if (new Uint8Array(buffer, 512, 4)[1] === 72) { const v = buffer.slice(512); return hdf({src: URL.createObjectURL(new Blob([v])), size: v.byteLength}); } throw new Error("it is of an unknown version"); }
  const sets = [];
  const element = (v, at) => { const word = v.getUint32(at, true); return word >> 16 ? {type: word & 0xffff, size: word >> 16, at: at + 4, next: at + 8} : {type: word, size: v.getUint32(at + 4, true), at: at + 8, next: at + 8 + Math.ceil(v.getUint32(at + 4, true) / 8) * 8}; };
  const numbers = (v, e) => { const T = MTYPES[e.type] ?? Uint8Array; return new T(v.buffer.slice(v.byteOffset + e.at, v.byteOffset + e.at + e.size)); };
  const matrix = (v, start, path) => {
    const flags = element(v, start), kind = v.getUint32(flags.at, true) & 255, sides = element(v, flags.next), shape = [...numbers(v, sides)], title = element(v, sides.next);
    const own = new TextDecoder().decode(numbers(v, title)), name = path || own || "Unnamed", rows = shape[0], total = shape.reduce((a, b) => a * b, 1);
    let at = title.next;
    if (kind === 1 || kind === 2) {
      let fields = [""];
      if (kind === 2) { const wide = element(v, at), list = element(v, wide.next), n = v.getInt32(wide.at, true), s = new TextDecoder("latin1").decode(numbers(v, list)); fields = Array.from({length: s.length / n}, (_, i) => s.slice(i * n, i * n + n).replace(/\0.*/s, "")); at = list.next; }
      for (let i = 0; i < total && sets.length < 1000; i++) for (const field of fields) { const e = element(v, at); if (e.size) matrix(v, e.at, name + (total > 1 || kind === 1 ? `{${i + 1}}` : "") + (field && "." + field)); at = e.next; }
      return;
    }
    const flat = [rows, total / rows || 0];
    if (kind === 4) { const text = numbers(v, element(v, at)); sets.push(block(name, [rows], "text", () => Array.from({length: rows}, (_, y) => Array.from({length: flat[1]}, (_, x) => String.fromCharCode(Number(text[x * rows + y]))).join("")))); return; }
    if (kind === 5 || !CLASSES[kind]) return;
    sets.push(block(name, flat, CLASSES[kind], () => numbers(v, element(v, at)), shape.length > 2 ? `was ${shape.join(" × ")}` : "", true));
  };
  const file = new DataView(buffer);
  for (let at = 128; at + 8 <= buffer.byteLength;) {
    const type = file.getUint32(at, true), size = file.getUint32(at + 4, true);
    if (type === 15) {
      const open = await new Response(new Blob([new Uint8Array(buffer, at + 8, size)]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer().catch(() => null);
      if (open) { const v = new DataView(open), e = element(v, 0); if (e.type === 14) matrix(v, e.at, ""); }
    } else if (type === 14) matrix(file, at + 8, "");
    at += 8 + size;
  }
  if (!sets.length) throw new Error("it holds nothing to show");
  return {sets};
}

const READ = {parquet, pq: parquet, arrow, feather: arrow, arrows: arrow, ipc: arrow, mat: matlab};
let opened;
serve(async job => {
  if (job.src) {
    opened = await (READ[job.ext] ?? hdf)(job);
    return {sets: opened.sets.map(({name, rows, columns, note}) => ({name, rows, columns, note}))};
  }
  const set = opened.sets[job.set], from = job.block * BLOCK, to = Math.min(set.rows, from + BLOCK), rows = await set.read(from, to);
  return {rows: rows.map((r, i) => [set.label ? set.label(from + i) : String(from + i + (set.columns[0]?.name === "0" || set.columns[0]?.name === "value" ? 0 : 1)), ...r.map(show)])};
});
