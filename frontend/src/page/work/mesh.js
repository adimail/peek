// Turns many small parts into a few big arrays. A graphics card draws one mesh of a
// million triangles far faster than ten thousand meshes of a hundred.
const linear = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
export const paint = (r, g, b) => [r, g, b].map(c => Math.round(linear(Math.min(1, Math.max(0, c))) * 255));

export class Merger {
  constructor() { this.parts = []; this.vertices = this.indices = 0; this.triangles = 0; }

  /** ranges: [{first, last, rgb}] in triangles, for parts whose faces have colours of their own. */
  add(position, normal, index, rgb, matrix, ranges) {
    this.parts.push({position, normal, index, rgb, matrix, ranges});
    this.vertices += position.length / 3;
    this.indices += index.length;
  }

  finish(extra = {}) {
    const position = new Float32Array(this.vertices * 3), normal = new Float32Array(this.vertices * 3);
    const color = new Uint8Array(this.vertices * 4).fill(255), index = new Uint32Array(this.indices);
    let v = 0, n = 0;
    for (const part of this.parts) {
      const m = part.matrix, p = part.position, q = part.normal, count = p.length / 3;
      if (!m) { position.set(p, v * 3); if (q) normal.set(q, v * 3); }
      else for (let i = 0; i < p.length; i += 3) {
        const o = v * 3 + i, x = p[i], y = p[i + 1], z = p[i + 2];
        for (let k = 0; k < 3; k++) {
          position[o + k] = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
          if (q) normal[o + k] = m[k] * q[i] + m[4 + k] * q[i + 1] + m[8 + k] * q[i + 2];
        }
      }
      for (let i = v; i < v + count; i++) color.set(part.rgb, i * 4);
      for (let i = 0; i < part.index.length; i++) index[n + i] = part.index[i] + v;
      for (const {first, last, rgb} of part.ranges ?? []) // faces never share corners, so each can be painted
        for (let i = first * 3; i < last * 3 + 3; i++) color.set(rgb, (part.index[i] + v) * 4);
      if (!q) smooth(position, normal, index, n, n + part.index.length);
      v += count;
      n += part.index.length;
    }
    this.parts = [];
    return {position, normal, color, index, ...extra};
  }
}

export function smooth(position, normal, index, from = 0, to = index.length) {
  for (let i = from; i < to; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
    const ux = position[b] - position[a], uy = position[b + 1] - position[a + 1], uz = position[b + 2] - position[a + 2];
    const vx = position[c] - position[a], vy = position[c + 1] - position[a + 1], vz = position[c + 2] - position[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const o of [a, b, c]) { normal[o] += nx; normal[o + 1] += ny; normal[o + 2] += nz; }
  }
}

/** The outline of every face: sides that only one triangle of the face has. */
export function outline({position, index}, most = 1_500_000) {
  if (!index.length || index.length > most * 3) return null;
  const count = position.length / 3, sides = new Float64Array(index.length);
  for (let i = 0; i < index.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = index[i + k], b = index[i + (k + 1) % 3];
    sides[i + k] = a < b ? a * count + b : b * count + a;
  }
  sides.sort();
  const lone = sides.filter((s, i) => s !== sides[i - 1] && s !== sides[i + 1]);
  const lines = new Float32Array(lone.length * 6);
  lone.forEach((side, i) => {
    const a = Math.floor(side / count) * 3, b = side % count * 3;
    lines.set(position.subarray(a, a + 3), i * 6);
    lines.set(position.subarray(b, b + 3), i * 6 + 3);
  });
  return lines;
}

export function bounds(position) {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < position.length; i += 3) for (let k = 0; k < 3; k++) {
    const x = position[i + k];
    if (x < box[k]) box[k] = x;
    if (x > box[k + 3]) box[k + 3] = x;
  }
  return box;
}

/** Large coordinates, as on maps, lose their detail on a graphics card. Moves them near zero. */
export function centred(points) {
  const box = bounds(points), out = new Float32Array(points.length);
  for (let i = 0; i < points.length; i++) out[i] = points[i] - (box[i % 3] + box[i % 3 + 3]) / 2;
  return out;
}
