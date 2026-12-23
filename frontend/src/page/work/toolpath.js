// G-code, for 3D printers and milling machines, as lines.
import {paint} from "./mesh.js";

const KINDS = [[/outer|external/i, [0.95, 0.55, 0.2]], [/inner|perimeter|wall/i, [0.95, 0.78, 0.35]], [/support/i, [0.35, 0.7, 0.85]],
               [/infill|fill/i, [0.75, 0.35, 0.45]], [/skin|surface|solid/i, [0.55, 0.45, 0.85]], [/skirt|brim|raft/i, [0.4, 0.75, 0.5]]];
const PRINT = paint(0.3, 0.72, 0.58), RAPID = paint(0.55, 0.58, 0.6);

export function toolpath(source) {
  const printer = /^[^;(\n]*G[01]\b[^;\n]*\bE-?[\d.]/m.test(source);
  const at = {X: 0, Y: 0, Z: 0, E: 0}, layers = [];
  let position = new Float32Array(1 << 16), color = new Uint8Array(1 << 17), n = 0;
  let absolute = true, absoluteE = true, scale = 1, mode = 0, tint = PRINT, layerZ = null, filament = 0;
  const line = (x, y, z, X, Y, Z, rgb) => {
    if (n + 6 > position.length) {
      const p = new Float32Array(position.length * 2), c = new Uint8Array(color.length * 2);
      p.set(position); c.set(color);
      position = p; color = c;
    }
    position.set([x, y, z, X, Y, Z], n);
    const o = n / 3 * 4;
    color.set(rgb, o); color[o + 3] = 255;
    color.set(rgb, o + 4); color[o + 7] = 255;
    n += 6;
  };
  let start = 0;
  while (start < source.length) {
    let end = source.indexOf("\n", start);
    if (end < 0) end = source.length;
    const raw = source.slice(start, end);
    start = end + 1;
    const type = raw.match(/^;\s*(?:TYPE|FEATURE)\s*:\s*(.+)/);
    if (type) { tint = paint(...KINDS.find(([k]) => k.test(type[1]))?.[1] ?? [0.3, 0.72, 0.58]); continue; }
    const code = raw.replace(/;.*|\([^)]*\)/g, "").toUpperCase();
    if (!code.trim()) continue;
    const words = {};
    let moves = false;
    for (const [, letter, value] of code.matchAll(/([A-Z])\s*(-?\+?\d*\.?\d+)/g)) {
      const v = +value;
      if (letter === "G") {
        if (v <= 3) mode = v;
        else if (v === 90) absolute = absoluteE = true;
        else if (v === 91) absolute = absoluteE = false;
        else if (v === 20) scale = 25.4;
        else if (v === 21) scale = 1;
        words.G = v;
      } else if (letter === "M") { if (v === 82) absoluteE = true; if (v === 83) absoluteE = false; words.M = v; }
      else { words[letter] = v; if ("XYZ".includes(letter)) moves = true; }
    }
    if (words.G === 92) { for (const k of "XYZE") if (k in words) at[k] = words[k] * (k === "E" ? 1 : scale); continue; }
    if (words.G === 28) { at.X = at.Y = at.Z = 0; continue; }
    if (words.G > 3 && words.G !== 90 && words.G !== 91) continue;
    const to = {...at};
    for (const k of "XYZ") if (k in words) to[k] = words[k] * scale + (absolute ? 0 : at[k]);
    if ("E" in words) to.E = words.E + (absoluteE ? 0 : at.E);
    const pushes = to.E > at.E, draws = printer ? pushes && moves : moves;
    if (pushes) filament += to.E - at.E;
    if (draws) {
      if (printer && to.Z !== layerZ) { layerZ = to.Z; layers.push(n / 3); }
      const rgb = printer ? tint : mode === 0 ? RAPID : PRINT;
      if (mode < 2) line(at.X, at.Y, at.Z, to.X, to.Y, to.Z, rgb);
      else arc(at, to, words, mode, scale, rgb, line);
    }
    Object.assign(at, to);
  }
  if (!n) throw new Error("it has no moves to draw");
  const facts = printer ? [`${layers.length.toLocaleString()} layers`, filament ? `${(filament / 1000).toFixed(2)} m of filament` : ""] : [];
  return {meshes: [{position: position.slice(0, n), color: color.slice(0, n / 3 * 4), lines: true}], layers, unit: "mm", facts};
}

function arc(at, to, {I = 0, J = 0, R}, mode, scale, rgb, line) {
  let cx = at.X + I * scale, cy = at.Y + J * scale;
  if (R) {
    const dx = to.X - at.X, dy = to.Y - at.Y, d = Math.hypot(dx, dy) || 1, r = R * scale;
    const h = Math.sqrt(Math.max(0, r * r - d * d / 4)) * (mode === 2 === r > 0 ? 1 : -1);
    cx = at.X + dx / 2 + dy / d * h;
    cy = at.Y + dy / 2 - dx / d * h;
  }
  const r = Math.hypot(at.X - cx, at.Y - cy), a = Math.atan2(at.Y - cy, at.X - cx);
  let turn = Math.atan2(to.Y - cy, to.X - cx) - a;
  if (mode === 2 && turn >= -1e-9) turn -= 2 * Math.PI;
  if (mode === 3 && turn <= 1e-9) turn += 2 * Math.PI;
  const steps = Math.min(200, Math.max(2, Math.ceil(Math.abs(turn) * 10)));
  let [x, y, z] = [at.X, at.Y, at.Z];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, last = i === steps;
    const [X, Y, Z] = [last ? to.X : cx + r * Math.cos(a + turn * t), last ? to.Y : cy + r * Math.sin(a + turn * t), at.Z + (to.Z - at.Z) * t];
    line(x, y, z, X, Y, Z, rgb);
    [x, y, z] = [X, Y, Z];
  }
}
