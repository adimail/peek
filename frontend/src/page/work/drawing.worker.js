// Flat drawings and maps: DXF, GeoJSON, TopoJSON, GPX, KML, KMZ and Shapefile. All become
// lists of lines in the same few arrays, ready to draw.
import {load, note, serve, unzip} from "./common.js";

/** Collects lines and areas by colour. Points of one colour lie next to each other in one array. */
class Sheet {
  constructor() { this.layers = new Map(); this.texts = []; this.box = [Infinity, Infinity, -Infinity, -Infinity]; this.count = 0; }
  layer(name, color, fill = false) {
    const key = `${name}\n${color}\n${fill}`;
    let l = this.layers.get(key);
    if (!l) this.layers.set(key, l = {name, color, fill, xy: new Float64Array(1024), n: 0, starts: []});
    return l;
  }
  line(layer, points) { // [x, y, x, y, …]
    if (points.length < 2) return;
    while (layer.n + points.length > layer.xy.length) { const more = new Float64Array(layer.xy.length * 2); more.set(layer.xy); layer.xy = more; }
    layer.starts.push(layer.n);
    layer.xy.set(points, layer.n);
    layer.n += points.length;
    const b = this.box;
    for (let i = 0; i < points.length; i += 2) {
      const x = points[i], y = points[i + 1];
      if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
    }
  }
  done(extra) {
    if (!(this.box[2] >= this.box[0]) || !Number.isFinite(this.box[2] - this.box[0])) throw new Error("it holds nothing to draw");
    return {layers: [...this.layers.values()].filter(l => l.n).map(l => ({name: l.name, color: l.color, fill: l.fill, xy: l.xy.slice(0, l.n), starts: Uint32Array.from([...l.starts, l.n])})), texts: this.texts.slice(0, 20000), box: this.box, ...extra};
  }
}

/* ---- DXF ---- */

const COLORS = {1: "#e5484d", 2: "#d9a400", 3: "#30a46c", 4: "#00a2c7", 5: "#3e63dd", 6: "#c44cc4", 8: "#8b8d8f", 9: "#b5b7b9"};
/** AutoCAD numbers its colours. 10 to 249 go round the colour circle. */
function indexed(n) {
  if (COLORS[n]) return COLORS[n];
  if (n >= 10 && n < 250) return `hsl(${Math.floor((n - 10) / 10) * 15} ${n % 2 ? 45 : 80}% ${[50, 42, 34, 27, 20][Math.floor(n % 10 / 2)]}%)`;
  return n >= 250 ? "#8b8d8f" : ""; // 7 is black on white and white on black, like the page's own ink
}

function dxf(buffer) {
  const bytes = new Uint8Array(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 18)) === "AutoCAD Binary DXF") throw new Error("it is a binary DXF");
  let text;
  try { text = new TextDecoder("utf-8", {fatal: true}).decode(bytes); } catch { text = new TextDecoder("windows-1252").decode(bytes); }
  let at = 0;
  const line = () => { let end = text.indexOf("\n", at); if (end < 0) end = text.length; const s = text.slice(at, text.charCodeAt(end - 1) === 13 ? end - 1 : end); at = end + 1; return s; };
  const pairs = [], codes = [];
  while (at < text.length) { codes.push(+line()); pairs.push(line()); }
  const n = pairs.length, layers = {}, blocks = {}, entities = [];
  let i = 0, section = "", block = null, units = 0;
  /** One thing: its type and everything up to the next. */
  const item = () => { const start = i++; while (i < n && codes[i] !== 0) i++; return {type: pairs[start].trim(), from: start + 1, to: i}; };
  const get = (e, code, other = 0) => { for (let k = e.from; k < e.to; k++) if (codes[k] === code) return code < 10 ? pairs[k].trim() : +pairs[k]; return other; };
  const all = (e, code) => { const out = []; for (let k = e.from; k < e.to; k++) if (codes[k] === code) out.push(+pairs[k]); return out; };
  while (i < n) {
    if (codes[i] !== 0) { if (codes[i] === 9 && pairs[i].trim() === "$INSUNITS") units = +pairs[i + 1]; i++; continue; }
    const e = item();
    if (e.type === "SECTION") section = get(e, 2, "");
    else if (e.type === "ENDSEC") section = "";
    else if (e.type === "LAYER") layers[get(e, 2, "")] = {color: get(e, 62, 7), hidden: get(e, 62, 7) < 0 || !!(+get(e, 70, 0) & 1)};
    else if (e.type === "BLOCK" && section === "BLOCKS") blocks[get(e, 2, "")] = block = {x: get(e, 10), y: get(e, 20), items: []};
    else if (e.type === "ENDBLK") block = null;
    else if (section === "ENTITIES" || block) (block ? block.items : entities).push(e);
  }
  const sheet = new Sheet(), unknown = {};
  let drawn = 0;
  const arc = (x, y, rx, ry, turn, a, b) => { // angles in radians, anticlockwise from a to b
    while (b <= a + 1e-9) b += Math.PI * 2;
    const steps = Math.max(6, Math.ceil((b - a) / (Math.PI * 2) * 72)), out = [];
    for (let k = 0; k <= steps; k++) { const t = a + (b - a) * k / steps, px = rx * Math.cos(t), py = ry * Math.sin(t); out.push(x + px * Math.cos(turn) - py * Math.sin(turn), y + px * Math.sin(turn) + py * Math.cos(turn)); }
    return out;
  };
  /** The curve between two points of a line with a bulge. */
  const bulged = (points, bulges, closed) => {
    const out = [], count = points.length / 2;
    for (let k = 0; k < count; k++) {
      const x = points[k * 2], y = points[k * 2 + 1], b = bulges[k] || 0, next = k + 1 < count ? k + 1 : closed ? 0 : -1;
      out.push(x, y);
      if (!b || next < 0) continue;
      const X = points[next * 2], Y = points[next * 2 + 1], angle = 4 * Math.atan(b), half = Math.hypot(X - x, Y - y) / 2, r = half / Math.sin(angle / 2), far = r * Math.cos(angle / 2);
      if (!half) continue;
      const cx = (x + X) / 2 - (Y - y) / (2 * half) * far, cy = (y + Y) / 2 + (X - x) / (2 * half) * far, start = Math.atan2(y - cy, x - cx), steps = Math.max(2, Math.ceil(Math.abs(angle) / 0.12));
      for (let s = 1; s < steps; s++) out.push(cx + Math.abs(r) * Math.cos(start + angle * s / steps), cy + Math.abs(r) * Math.sin(start + angle * s / steps));
    }
    if (closed && count) out.push(points[0], points[1]);
    return out;
  };
  const spline = (degree, knots, points, weights) => {
    const count = points.length / 2, out = [];
    if (knots.length < count + degree + 1 || degree < 1 || degree > 10) return points;
    const low = knots[degree], high = knots[count], steps = Math.min(400, count * 8);
    for (let s = 0; s <= steps; s++) {
      const t = low + (high - low) * Math.min(s / steps, 1 - 1e-9);
      let k = degree;
      while (k < count - 1 && knots[k + 1] <= t) k++;
      const d = [];
      for (let j = 0; j <= degree; j++) { const p = j + k - degree, w = weights[p] ?? 1; d.push([points[p * 2] * w, points[p * 2 + 1] * w, w]); }
      for (let r = 1; r <= degree; r++) for (let j = degree; j >= r; j--) { const a = knots[j + k - degree], span = knots[j + 1 + k - r] - a, f = span ? (t - a) / span : 0; d[j] = d[j].map((v, q) => (1 - f) * d[j - 1][q] + f * v); }
      out.push(d[degree][0] / d[degree][2], d[degree][1] / d[degree][2]);
    }
    return out;
  };
  const draw = (list, m, outer, depth) => {
    let poly = null;
    const put = (e, points, fill = false) => {
      const own = get(e, 8, "0"), name = own === "0" && outer ? outer.layer : own, layer = layers[name];
      if (layer?.hidden || get(e, 60, 0) === 1) return;
      let c = get(e, 62, 256);
      const rgb = get(e, 420, -1);
      if (c === 0 && outer) c = outer.color;
      const color = rgb >= 0 ? "#" + rgb.toString(16).padStart(6, "0") : indexed(Math.abs(c === 256 || c === 0 ? layer?.color ?? 7 : c));
      const out = new Array(points.length);
      for (let k = 0; k < points.length; k += 2) { out[k] = m[0] * points[k] + m[2] * points[k + 1] + m[4]; out[k + 1] = m[1] * points[k] + m[3] * points[k + 1] + m[5]; }
      sheet.line(sheet.layer(name, color, fill), out);
    };
    const flip = (e, points) => { if (get(e, 230, 1) < 0) for (let k = 0; k < points.length; k += 2) points[k] = -points[k]; return points; };
    for (const e of list) {
      if (++drawn > 2e6) return;
      if (drawn % 20000 === 0) note(`Drawing ${drawn.toLocaleString()} parts`);
      const x = get(e, 10), y = get(e, 20);
      if (e.type === "LINE") put(e, [x, y, get(e, 11), get(e, 21)]);
      else if (e.type === "CIRCLE") put(e, flip(e, arc(x, y, get(e, 40), get(e, 40), 0, 0, Math.PI * 2)));
      else if (e.type === "ARC") put(e, flip(e, arc(x, y, get(e, 40), get(e, 40), 0, get(e, 50) * Math.PI / 180, get(e, 51) * Math.PI / 180)));
      else if (e.type === "ELLIPSE") { const X = get(e, 11), Y = get(e, 21), r = Math.hypot(X, Y); put(e, arc(x, y, r, r * get(e, 40, 1) * (get(e, 230, 1) < 0 ? -1 : 1), Math.atan2(Y, X), get(e, 41, 0), get(e, 42, Math.PI * 2))); }
      else if (e.type === "LWPOLYLINE") {
        const points = [], bulges = [];
        for (let k = e.from; k < e.to; k++) { if (codes[k] === 10) { points.push(+pairs[k], 0); bulges.push(0); } else if (codes[k] === 20 && points.length) points[points.length - 1] = +pairs[k]; else if (codes[k] === 42 && bulges.length) bulges[bulges.length - 1] = +pairs[k]; }
        put(e, flip(e, bulged(points, bulges, +get(e, 70, 0) & 1)));
      } else if (e.type === "POLYLINE") poly = {e, points: [], bulges: []};
      else if (e.type === "VERTEX" && poly) { if (!(+get(e, 70, 0) & 128 && !(+get(e, 70, 0) & 64))) { poly.points.push(x, y); poly.bulges.push(get(e, 42)); } }
      else if (e.type === "SEQEND" && poly) { put(poly.e, flip(poly.e, bulged(poly.points, poly.bulges, +get(poly.e, 70, 0) & 1))); poly = null; }
      else if (e.type === "SPLINE") { const xs = all(e, 10), ys = all(e, 20), p = xs.flatMap((v, k) => [v, ys[k]]); if (p.length) put(e, spline(+get(e, 71, 3), all(e, 40), p, all(e, 41))); else { const fx = all(e, 11), fy = all(e, 21); put(e, fx.flatMap((v, k) => [v, fy[k]])); } }
      else if (e.type === "SOLID" || e.type === "TRACE" || e.type === "3DFACE") { const p = [x, y, get(e, 11), get(e, 21)], q = [get(e, 12), get(e, 22)], r = [get(e, 13, q[0]), get(e, 23, q[1])]; put(e, e.type === "3DFACE" ? [...p, ...q, ...r, x, y] : [...p, ...r, ...q, x, y], e.type !== "3DFACE"); }
      else if (e.type === "POINT") put(e, [x, y, x, y]);
      else if (e.type === "LEADER") { const ys = all(e, 20); put(e, all(e, 10).flatMap((v, k) => [v, ys[k]])); }
      else if (e.type === "HATCH") hatch(e, put, arc, bulged);
      else if (/^(M?TEXT|ATTRIB|ATTDEF)$/.test(e.type)) {
        if (e.type === "ATTDEF" && depth) continue;
        let s = "";
        for (let k = e.from; k < e.to; k++) if (codes[k] === 1 || codes[k] === 3 && e.type === "MTEXT") s += pairs[k];
        s = s.replace(/\\U\+([\da-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/%%c/gi, "⌀").replace(/%%d/gi, "°").replace(/%%p/gi, "±").replace(/%%[uo]/gi, "");
        if (e.type === "MTEXT") s = s.replace(/\\P/g, "\n").replace(/\\S([^;^#/]*)[\^#/]([^;]*);/g, "$1/$2").replace(/\\[ACcFfHhQTWpk][^;\\]*;/g, "").replace(/\\[LlOoKk~]/g, "").replace(/[{}]/g, "");
        const name = get(e, 8, "0"), layer = layers[name];
        if (!s.trim() || layer?.hidden) continue;
        const middle = e.type !== "MTEXT" && (+get(e, 72, 0) || +get(e, 73, 0)), px = middle ? get(e, 11, x) : x, py = middle ? get(e, 21, y) : y, scale = Math.hypot(m[0], m[1]);
        const turn = e.type === "MTEXT" && get(e, 11, 0) ? Math.atan2(get(e, 21), get(e, 11)) : get(e, 50) * Math.PI / 180, c = +get(e, 62, 256), how = e.type === "MTEXT" ? +get(e, 71, 1) : 0;
        const X = m[0] * px + m[2] * py + m[4], Y = m[1] * px + m[3] * py + m[5];
        sheet.texts.push({x: X, y: Y, s, size: get(e, 40, 1) * scale, turn: turn + Math.atan2(m[1], m[0]), color: indexed(Math.abs(c === 256 || !c ? layer?.color ?? 7 : c)),
          align: how ? ["left", "center", "right"][(how - 1) % 3] : ["left", "center", "right", "left", "center"][+get(e, 72, 0)] ?? "left", base: how ? ["top", "middle", "bottom"][Math.floor((how - 1) / 3)] : ["alphabetic", "bottom", "middle", "top"][+get(e, 73, 0)] ?? "alphabetic"});
        const b = sheet.box; b[0] = Math.min(b[0], X); b[2] = Math.max(b[2], X); b[1] = Math.min(b[1], Y); b[3] = Math.max(b[3], Y);
      } else if (e.type === "INSERT" || e.type === "DIMENSION") {
        const b = blocks[get(e, 2, "")];
        if (!b || depth > 12) continue;
        const dim = e.type === "DIMENSION", sx = dim ? 1 : get(e, 41, 1), sy = dim ? 1 : get(e, 42, 1), a = dim ? 0 : get(e, 50) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), mirror = !dim && get(e, 230, 1) < 0 ? -1 : 1;
        const columns = dim ? 1 : Math.min(+get(e, 70, 1) || 1, 500), rows = dim ? 1 : Math.min(+get(e, 71, 1) || 1, 500), color = +get(e, 62, 256), layer = get(e, 8, "0");
        for (let r = 0; r < rows; r++) for (let q = 0; q < columns; q++) {
          const ox = q * get(e, 44), oy = r * get(e, 45), tx = (dim ? 0 : x) + c * ox - s * oy - (c * sx * b.x - s * sy * b.y), ty = (dim ? 0 : y) + s * ox + c * oy - (s * sx * b.x + c * sy * b.y);
          const own = [mirror * c * sx, s * sx, mirror * -s * sy, c * sy, mirror * tx, ty];
          draw(b.items, [m[0] * own[0] + m[2] * own[1], m[1] * own[0] + m[3] * own[1], m[0] * own[2] + m[2] * own[3], m[1] * own[2] + m[3] * own[3], m[0] * own[4] + m[2] * own[5] + m[4], m[1] * own[4] + m[3] * own[5] + m[5]],
            {layer, color: color === 256 || color === 0 ? layers[layer]?.color ?? 7 : color}, depth + 1);
        }
      } else if (!/^(ENDSEC|EOF|VIEWPORT|SEQEND|VERTEX)$/.test(e.type)) unknown[e.type] = (unknown[e.type] ?? 0) + 1;
    }
  };
  function hatch(e, put, arc, bulged) {
    if (+get(e, 70, 0) !== 1) return; // patterns would only hide the lines around them
    for (let k = e.from; k < e.to; k++) {
      if (codes[k] !== 92) continue;
      const kind = +pairs[k];
      if (kind & 2) {
        const points = [], bulges = [];
        let left = 0;
        for (k++; k < e.to; k++) { if (codes[k] === 93) left = +pairs[k]; else if (codes[k] === 10 && points.length / 2 < left) { points.push(+pairs[k], +pairs[k + 1]); bulges.push(0); } else if (codes[k] === 42) bulges[bulges.length - 1] = +pairs[k]; else if (codes[k] === 97 || codes[k] === 92) break; }
        put(e, bulged(points, bulges, true), true);
      } else {
        const points = [];
        for (k++; k < e.to && codes[k] !== 97 && codes[k] !== 92; k++) {
          if (codes[k] !== 72) continue;
          const v = {}, edge = +pairs[k];
          for (k++; k < e.to && ![72, 97, 92].includes(codes[k]); k++) v[codes[k]] ??= +pairs[k];
          k--;
          if (edge === 1) points.push(v[10], v[20], v[11], v[21]);
          if (edge === 2) { const s = v[73] ? 1 : -1, p = arc(v[10], v[20], v[40], v[40], 0, s * (s > 0 ? v[50] : v[51]) * Math.PI / 180, s * (s > 0 ? v[51] : v[50]) * Math.PI / 180); if (s < 0) for (let q = p.length - 2; q >= 0; q -= 2) points.push(p[q], p[q + 1]); else points.push(...p); }
        }
        if (points.length > 4) put(e, points, true);
      }
      k--;
    }
  }
  draw(entities, [1, 0, 0, 1, 0, 0], null, 0);
  const unit = {1: "in", 2: "ft", 4: "mm", 5: "cm", 6: "m"}[units] ?? "";
  return sheet.done({flat: true, unit, about: `${entities.length.toLocaleString()} parts`});
}

/* ---- Maps ---- */

const PALETTE = ["#0b7a5b", "#3e63dd", "#d97706", "#c0416a", "#7c5cd6", "#0891b2"];
/** Mercator, as on every map on the web, for places in degrees. */
const place = (x, y) => [x, Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, y)) * Math.PI / 360)) * 180 / Math.PI];

class Atlas extends Sheet {
  constructor(degrees = true) { super(); this.degrees = degrees; this.kinds = {point: 0, line: 0, area: 0}; this.points = []; this.real = [Infinity, Infinity, -Infinity, -Infinity]; }
  spot(c) { const r = this.real; if (c[0] < r[0]) r[0] = c[0]; if (c[1] < r[1]) r[1] = c[1]; if (c[0] > r[2]) r[2] = c[0]; if (c[1] > r[3]) r[3] = c[1]; return this.degrees ? place(c[0], c[1]) : [c[0], c[1]]; }
  path(list) { const out = []; for (const c of list) { const [x, y] = this.spot(c); out.push(x, y); } return out; }
  shape(kind, coordinates, name, color) {
    if (!coordinates) return;
    if (kind === "Point") { const [x, y] = this.spot(coordinates), b = this.box; this.points.push(x, y); this.kinds.point++; b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); if (name) this.texts.push({x, y, s: name, near: true}); }
    else if (kind === "MultiPoint") coordinates.forEach(c => this.shape("Point", c, ""));
    else if (kind === "LineString") { this.kinds.line++; this.line(this.layer("line", color ?? PALETTE[1]), this.path(coordinates)); }
    else if (kind === "MultiLineString") coordinates.forEach(c => this.shape("LineString", c, "", color));
    else if (kind === "Polygon") { this.kinds.area++; for (const ring of coordinates) this.line(this.layer("area", color ?? PALETTE[0], true), this.path(ring)); if (name && coordinates[0]?.length) { const p = this.path(coordinates[0]); let x = [Infinity, -Infinity], y = [Infinity, -Infinity]; for (let i = 0; i < p.length; i += 2) { x = [Math.min(x[0], p[i]), Math.max(x[1], p[i])]; y = [Math.min(y[0], p[i + 1]), Math.max(y[1], p[i + 1])]; } this.texts.push({x: (x[0] + x[1]) / 2, y: (y[0] + y[1]) / 2, s: name, wide: x[1] - x[0], area: true}); } }
    else if (kind === "MultiPolygon") { const big = coordinates.reduce((a, b) => (b[0]?.length ?? 0) > (a[0]?.length ?? 0) ? b : a, []); coordinates.forEach(c => this.shape("Polygon", c, c === big ? name : "", color)); }
  }
  finish(count) {
    if (this.box[0] === this.box[2] && this.points.length === 2) { this.box[0] -= 0.01; this.box[2] += 0.01; this.box[1] -= 0.01; this.box[3] += 0.01; }
    const k = this.kinds, words = [["point", "points"], ["line", "lines"], ["area", "areas"]].filter(([w]) => k[w]).map(([w, many]) => `${k[w].toLocaleString()} ${k[w] === 1 ? w : many}`);
    const show = v => (+v.toFixed(4)).toString();
    return this.done({points: Float64Array.from(this.points), map: this.degrees, about: [count ? `${count.toLocaleString()} item${count === 1 ? "" : "s"}` : "", ...words, this.degrees ? `${show(this.real[1])}, ${show(this.real[0])} to ${show(this.real[3])}, ${show(this.real[2])}` : ""].filter(Boolean).join(" · ")});
  }
}
const titled = p => { const v = p?.name ?? p?.NAME ?? p?.Name ?? p?.title ?? p?.label ?? p?.ADMIN ?? ""; return typeof v === "string" ? v.slice(0, 60) : ""; };
const safe = c => typeof c === "string" && /^(#[\da-f]{3,8}|[a-z]{3,20})$/i.test(c) ? c : undefined;

function geojson(buffer) {
  let data = JSON.parse(new TextDecoder().decode(buffer));
  if (data.type === "Topology") data = topology(data);
  const list = [];
  const walk = (g, p, depth = 0) => { if (!g || depth > 20) return; if (g.type === "FeatureCollection") g.features.forEach(f => walk(f, null, depth + 1)); else if (g.type === "Feature") walk(g.geometry, g.properties, depth + 1); else if (g.type === "GeometryCollection") g.geometries.forEach(x => walk(x, p, depth + 1)); else list.push([g, p]); };
  walk(data);
  if (!list.length || !list.some(([g]) => g.coordinates)) throw new Error("it holds no places");
  const first = ([a]) => typeof a === "number" ? a : Array.isArray(a) ? first(a) : 0;
  const degrees = list.slice(0, 200).every(([g]) => Math.abs(first(g.coordinates ?? [0])) <= 360), atlas = new Atlas(degrees);
  for (const [g, p] of list) atlas.shape(g.type, g.coordinates, titled(p), safe(p?.stroke ?? p?.fill ?? p?.["marker-color"]));
  return atlas.finish(list.length);
}

/** TopoJSON stores borders once, though two countries share them. */
function topology(t) {
  const {scale = [1, 1], translate = [0, 0]} = t.transform ?? {}, arcs = t.arcs.map(a => { let x = 0, y = 0; return a.map(p => t.transform ? [(x += p[0]) * scale[0] + translate[0], (y += p[1]) * scale[1] + translate[1]] : p); });
  const line = list => list.flatMap((n, i) => { const a = n < 0 ? [...arcs[~n]].reverse() : arcs[n]; return i ? a.slice(1) : a; }), point = p => t.transform ? [p[0] * scale[0] + translate[0], p[1] * scale[1] + translate[1]] : p;
  const open = g => { const f = {type: "Feature", properties: g.properties}, c = {Point: () => point(g.coordinates), MultiPoint: () => g.coordinates.map(point), LineString: () => line(g.arcs), MultiLineString: () => g.arcs.map(line), Polygon: () => g.arcs.map(line), MultiPolygon: () => g.arcs.map(p => p.map(line))}[g.type];
    return g.type === "GeometryCollection" ? {type: "FeatureCollection", features: g.geometries.map(open)} : {...f, geometry: c ? {type: g.type, coordinates: c()} : null}; };
  return {type: "FeatureCollection", features: Object.values(t.objects).map(open)};
}

/** A worker has no XML reader, and these files are simple. */
function* tags(text) {
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)([^>]*?)(\/?)>|([^<]+)/g;
  for (let m; (m = re.exec(text));) {
    if (m[3]) yield {name: m[3].replace(/^.*:/, ""), end: !!m[2], self: !!m[5], attrs: m[4]};
    else if (m[1] ?? m[6]) yield {text: m[1] ?? m[6].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")};
  }
}
const attr = (s, name) => s.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)`))?.[1];

function gpx(buffer) {
  const atlas = new Atlas(), text = new TextDecoder().decode(buffer);
  let line = null, point = null, field = "", name = "", length = 0, climb = 0, last = null, tracks = 0, times = [];
  for (const t of tags(text)) {
    if (t.text !== undefined) { if (point && field === "ele") point.ele = +t.text; if (point && field === "time" && t.text.trim()) { times[0] ??= t.text.trim(); times[1] = t.text.trim(); } if (point && !line && field === "name") name += t.text; continue; }
    if (/^(trkseg|rte)$/.test(t.name)) { if (!t.end) { line = []; last = null; } else { if (line.length > 1) { atlas.shape("LineString", line, "", PALETTE[tracks++ % PALETTE.length]); } line = null; } }
    else if (/^(trkpt|rtept|wpt)$/.test(t.name)) {
      if (!t.end) { point = [+attr(t.attrs, "lon"), +attr(t.attrs, "lat")]; name = ""; }
      if ((t.end || t.self) && point) {
        if (line) { line.push(point); if (last) { length += distance(last, point); if (point.ele > last.ele) climb += point.ele - last.ele; } last = point; } else atlas.shape("Point", point, name.trim());
        point = null;
      }
    }
    field = t.end || t.self ? "" : t.name;
  }
  const out = atlas.finish(), hours = times.length ? (new Date(times[1]) - new Date(times[0])) / 36e5 : 0;
  if (length) out.about = [`${length.toFixed(length < 10 ? 2 : 1)} km`, climb > 1 ? `${Math.round(climb)} m up` : "", hours > 0 && hours < 1e4 ? `${Math.floor(hours)} h ${Math.round(hours % 1 * 60)} min` : "", out.about].filter(Boolean).join(" · ");
  return out;
}
function distance([x, y], [X, Y]) { const r = Math.PI / 180, a = Math.sin((Y - y) * r / 2) ** 2 + Math.cos(y * r) * Math.cos(Y * r) * Math.sin((X - x) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(Math.min(1, a))); }

async function kml(buffer) {
  if (new Uint8Array(buffer, 0, 2)[0] === 80) { const files = unzip(buffer), name = Object.keys(files).find(n => /\.kml$/i.test(n)); if (!name) throw new Error("it holds no map"); buffer = (await files[name]()).buffer; }
  const atlas = new Atlas(), text = new TextDecoder().decode(buffer);
  let path = [], name = "", kind = "", rings = [], count = 0, track = [];
  const read = s => s.trim().split(/\s+/).map(p => p.split(",").map(Number)).filter(p => p.length > 1 && p.every(Number.isFinite));
  for (const t of tags(text)) {
    if (t.text !== undefined) {
      const here = path.at(-1);
      if (here === "name" && path.at(-2) === "Placemark") name = t.text.trim();
      else if (here === "coordinates") { const c = read(t.text); if (!c.length) continue; if (kind === "Point") atlas.shape("Point", c[0], name); else if (kind === "LineString") atlas.shape("LineString", c); else rings.push(c); }
      else if (here === "coord") { const c = t.text.trim().split(/\s+/).map(Number); if (c.length > 1) track.push(c); }
      continue;
    }
    if (t.end) { if (t.name === "Polygon" && rings.length) { atlas.shape("Polygon", rings, name); rings = []; } if (t.name === "Track" && track.length > 1) { atlas.shape("LineString", track); track = []; } if (t.name === "Placemark") name = ""; const at = path.lastIndexOf(t.name); if (at >= 0) path.length = at; }
    else if (!t.self) { path.push(t.name); if (t.name === "Placemark") count++; if (/^(Point|LineString|LinearRing|Polygon)$/.test(t.name)) kind = t.name; }
  }
  return atlas.finish(count);
}

async function shp(buffer, {src}) {
  const v = new DataView(buffer);
  if (v.getInt32(0) !== 9994) throw new Error("it is not a shapefile");
  const box = [36, 44, 52, 60].map(o => v.getFloat64(o, true)), degrees = box.every((n, i) => Math.abs(n) <= (i % 2 ? 90.001 : 360.001)), atlas = new Atlas(degrees), names = await dbf(src).catch(() => []);
  let count = 0;
  for (let at = 100; at + 12 <= buffer.byteLength;) {
    const size = v.getInt32(at + 4) * 2, p = at + 8, kind = v.getInt32(p, true) % 10, name = names[count] ?? "";
    count++;
    const xy = o => [v.getFloat64(o, true), v.getFloat64(o + 8, true)];
    if (kind === 1) atlas.shape("Point", xy(p + 4), name);
    else if (kind === 8) { const n = v.getInt32(p + 36, true); for (let i = 0; i < n; i++) atlas.shape("Point", xy(p + 40 + i * 16), ""); }
    else if (kind === 3 || kind === 5) {
      const parts = v.getInt32(p + 36, true), n = v.getInt32(p + 40, true), start = i => i < parts ? v.getInt32(p + 44 + i * 4, true) : n, body = p + 44 + parts * 4;
      const lines = Array.from({length: parts}, (_, i) => Array.from({length: start(i + 1) - start(i)}, (_, k) => xy(body + (start(i) + k) * 16)));
      if (kind === 3) atlas.shape("MultiLineString", lines); else atlas.shape("Polygon", lines, name);
    }
    at += 8 + size;
  }
  return atlas.finish(count);
}
/** Names of places are in a second file next to the first. */
async function dbf(src) {
  const response = await fetch(src.replace(/shp$/, "dbf").replace(/SHP$/, "DBF"));
  if (!response.ok) return [];
  const b = await response.arrayBuffer(), v = new DataView(b), text = new TextDecoder(), rows = v.getUint32(4, true), head = v.getUint16(8, true), wide = v.getUint16(10, true);
  let at = 1, best = null;
  for (let f = 32; f + 32 <= head && v.getUint8(f) !== 13; f += 32) { const name = text.decode(new Uint8Array(b, f, 11)).replace(/\0.*/s, ""), size = v.getUint8(f + 16), rank = ["name", "name_en", "admin", "title", "label", "namelsad"].indexOf(name.toLowerCase()); if (rank >= 0 && v.getUint8(f + 11) === 67 && (!best || rank < best.rank)) best = {at, size, rank}; at += size; }
  return best ? Array.from({length: Math.min(rows, 200000)}, (_, i) => text.decode(new Uint8Array(b, head + i * wide + best.at, best.size)).trim()) : [];
}

const READ = {dxf, geojson, topojson: geojson, gpx, kml, kmz: kml, shp};
serve(async job => READ[job.ext](await load(job.src), job));
