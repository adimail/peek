// Atoms and bonds from PDB, MOL, SDF, XYZ and CIF files.
import {paint} from "./mesh.js";

// Colours as chemists know them, and how big each atom is, in ångström.
const LOOK = {H: [0xf2f2f2, 0.31], C: [0x6b7075, 0.76], N: [0x3f62e8, 0.71], O: [0xe8402f, 0.66], F: [0x74d058, 0.57], P: [0xf0882a, 1.07], S: [0xe8c62f, 1.05],
  CL: [0x3cc94a, 1.02], BR: [0xa0402c, 1.2], I: [0x8a35a8, 1.39], NA: [0xa566e0, 1.66], MG: [0x7ddc3a, 1.41], K: [0x8c50c8, 2.03], CA: [0x58c84a, 1.76],
  FE: [0xd8703a, 1.32], ZN: [0x7f82b0, 1.22], CU: [0xc88038, 1.32], MN: [0x9a78c4, 1.39], SI: [0xd8b088, 1.11], B: [0xf0a8a0, 0.84], AU: [0xf2c53d, 1.36], AG: [0xb8bcc2, 1.45]};
const look = e => LOOK[e] ?? [0xd06a9c, 1.3];

function read(kind, source) {
  const atoms = [], bonds = [];
  const lines = source.split(/\r?\n/);
  const put = (e, x, y, z) => { if (Number.isFinite(+x + +y + +z)) atoms.push({e: e.toUpperCase().replace(/[^A-Z]/g, ""), p: [+x, +y, +z]}); };
  if (kind === "xyz") for (const line of lines.slice(2, 2 + +lines[0])) put(...line.trim().split(/\s+/));
  else if (kind === "pdb" || kind === "ent") {
    for (const l of lines) {
      if (l.startsWith("ENDMDL")) break; // the first of several poses
      if (/^(ATOM|HETATM)/.test(l) && " A".includes(l[16] ?? " ")) put(l.slice(76, 78).trim() || l.slice(12, 14).replace(/\d/g, "").trim(), l.slice(30, 38), l.slice(38, 46), l.slice(46, 54));
    }
  } else if (kind === "mol" || kind === "sdf") {
    const at = lines.findIndex(l => /V[23]000\s*$/.test(l));
    if (/V3000/.test(lines[at])) for (const l of lines) {
      const m = l.match(/^M\s+V30\s+\d+\s+([A-Z][a-z]?)\s+(\S+)\s+(\S+)\s+(\S+)/), b = l.match(/^M\s+V30\s+\d+\s+\d+\s+(\d+)\s+(\d+)\s*$/);
      if (m) put(m[1], m[2], m[3], m[4]); else if (b) bonds.push([b[1] - 1, b[2] - 1]);
    } else {
      const [n, m] = [+lines[at].slice(0, 3), +lines[at].slice(3, 6)];
      for (const l of lines.slice(at + 1, at + 1 + n)) put(l.slice(31, 34).trim(), l.slice(0, 10), l.slice(10, 20), l.slice(20, 30));
      for (const l of lines.slice(at + 1 + n, at + 1 + n + m)) bonds.push([+l.slice(0, 3) - 1, +l.slice(3, 6) - 1]);
    }
  } else { // CIF: a table whose columns are named above it
    let head = [];
    for (const l of lines) {
      const line = l.trim();
      if (line === "loop_") head = [];
      else if (line.startsWith("_atom_site")) head.push(line.split(/\s/)[0].replace(/^_atom_site[._]/, ""));
      else if (head.length && line && !/^[#_]/.test(line)) {
        const cell = line.match(/'[^']*'|"[^"]*"|\S+/g), get = (...names) => cell[head.findIndex(h => names.includes(h))];
        if (cell.length === head.length && get("Cartn_x")) put(get("type_symbol") ?? "C", get("Cartn_x"), get("Cartn_y"), get("Cartn_z"));
        else if (cell.length === head.length && get("fract_x")) {
          const size = k => parseFloat(source.match(new RegExp(`_cell_${k}\\s+([\\d.]+)`))?.[1] ?? (k.startsWith("angle") ? 90 : 1));
          const [a, b, c] = ["length_a", "length_b", "length_c"].map(size), [al, be, ga] = ["angle_alpha", "angle_beta", "angle_gamma"].map(k => size(k) * Math.PI / 180);
          const [x, y, z] = ["fract_x", "fract_y", "fract_z"].map(k => parseFloat(get(k)));
          const u = (Math.cos(al) - Math.cos(be) * Math.cos(ga)) / Math.sin(ga), w = Math.sqrt(Math.max(0, 1 - Math.cos(be) ** 2 - u * u));
          put((get("type_symbol") ?? get("label")).replace(/[\d+-].*/, ""), a * x + b * Math.cos(ga) * y + c * Math.cos(be) * z, b * Math.sin(ga) * y + c * u * z, c * w * z);
        }
      }
    }
  }
  return {atoms, bonds};
}

/** Atoms closer than their sizes allow are bonded. A grid keeps this quick for proteins. */
function guess(atoms) {
  const cells = new Map(), key = p => p.map(c => Math.floor(c / 2.6)).join(), bonds = [];
  atoms.forEach((a, i) => {
    const [x, y, z] = a.p.map(c => Math.floor(c / 2.6));
    for (let dx = -1; dx < 2; dx++) for (let dy = -1; dy < 2; dy++) for (let dz = -1; dz < 2; dz++)
      for (const j of cells.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
        const b = atoms[j], d = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
        if (d > 0.4 && d < (look(a.e)[1] + look(b.e)[1]) * 1.18 && !(a.e === "H" && b.e === "H")) bonds.push([j, i]);
      }
    const k = key(a.p);
    if (cells.has(k)) cells.get(k).push(i); else cells.set(k, [i]);
  });
  return bonds;
}

export function molecule(kind, source) {
  const {atoms, bonds: given} = read(kind, source);
  if (!atoms.length) throw new Error("it has no atoms");
  const bonds = given.length ? given.filter(([a, b]) => atoms[a] && atoms[b]) : guess(atoms);
  const position = new Float32Array(atoms.length * 3), color = new Uint8Array(atoms.length * 4).fill(255), size = new Float32Array(atoms.length);
  atoms.forEach(({e, p}, i) => {
    const [hex, r] = look(e);
    position.set(p, i * 3);
    color.set(paint((hex >> 16) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255), i * 4);
    size[i] = r * 0.42;
  });
  const formula = Object.entries(Object.groupBy?.(atoms, a => a.e) ?? {}).sort(([a], [b]) => (b === "C") - (a === "C") || (b === "H") - (a === "H") || (a < b ? -1 : 1))
    .map(([e, all]) => e[0] + e.slice(1).toLowerCase() + (all.length > 1 ? all.length : "")).join(" ");
  return {meshes: [{position, color, size, bonds: Uint32Array.from(bonds.flat())}], up: "y", unit: "Å", facts: [`${atoms.length.toLocaleString()} atoms`, formula.length < 60 ? formula : ""]};
}
