// Medical pictures: X-rays, CT and MRI. Shows the picture, never who it is of.
export async function dicom(buffer, {spread, jpeg2000}) {
  const b = new Uint8Array(buffer), v = new DataView(buffer), text = (at, n) => String.fromCharCode(...b.subarray(at, at + n)).replace(/[\0 ]+$/, "");
  const marked = text(128, 4) === "DICM", tags = {};
  let at = marked ? 132 : 0, explicit = marked, little = true, syntax = "1.2.840.10008.1.2", parts = null;
  while (at + 8 <= b.length) {
    const first = v.getUint16(at, true) === 2, order = first || little, group = v.getUint16(at, order), element = v.getUint16(at + 2, order);
    if (!first && group !== 2 && marked && tags["2,16"] && syntax !== tags["2,16"]) { // the rest is written as the start says
      syntax = tags["2,16"];
      explicit = syntax !== "1.2.840.10008.1.2";
      little = syntax !== "1.2.840.10008.1.2.2";
      if (syntax === "1.2.840.10008.1.2.1.99") throw new Error("it is packed in a way that is not known here");
      continue;
    }
    let size, kind = "";
    if (explicit || group === 2) {
      kind = text(at + 4, 2);
      if (/OB|OW|OF|OD|OL|SQ|UC|UN|UR|UT|SV|UV|OV/.test(kind)) { size = v.getUint32(at + 8, order); at += 12; } else { size = v.getUint16(at + 6, order); at += 8; }
    } else { size = v.getUint32(at + 4, order); at += 8; }
    const name = `${group},${element}`;
    if (group === 0x7fe0 && element === 0x10) {
      if (size !== 0xffffffff) { parts = [b.subarray(at, at + size)]; break; }
      parts = [];
      while (at + 8 <= b.length && v.getUint16(at + 2, true) === 0xe000) { const n = v.getUint32(at + 4, true); parts.push(b.slice(at + 8, at + 8 + n)); at += 8 + n; }
      parts.shift(); // where each picture starts
      break;
    }
    if (size === 0xffffffff) { at = skip(v, at, explicit); continue; }
    if (size <= 256) tags[name] = kind === "US" || kind === "SS" || !explicit && size === 2 ? v.getUint16(at, order) : text(at, size);
    at += size;
  }
  const n = (g, e, other) => parseFloat(tags[`${g},${e}`] ?? other), width = n(0x28, 0x11), height = n(0x28, 0x10);
  if (!parts?.length || !(width * height > 0)) throw new Error("it holds no picture");
  const bits = n(0x28, 0x100, 16), channels = n(0x28, 2, 1), frames = n(0x28, 8, 1) || 1, about = [text2(tags["8,96"]), text2(tags["8,4158"] ?? "")].filter(Boolean).join(", ");
  if (/1\.2\.4\.(50|51)$/.test(syntax) || /1\.2\.4\.9[01]$/.test(syntax)) {
    const one = frames > 1 ? parts.slice(0, Math.max(1, Math.round(parts.length / frames))) : parts, whole = new Uint8Array(await new Blob(one).arrayBuffer());
    if (/9[01]$/.test(syntax)) return {...await jpeg2000(whole.buffer), note: about};
    const bitmap = await createImageBitmap(new Blob([whole], {type: "image/jpeg"}));
    return {width: bitmap.width, height: bitmap.height, bitmap, note: about};
  }
  if (!/1\.2(\.1|\.2)?$/.test(syntax)) throw new Error("it is packed in a way that is not known here");
  const slope = n(0x28, 0x1053, 1) || 1, base = n(0x28, 0x1052, 0) || 0, signed = n(0x28, 0x103, 0) === 1, inverse = /MONOCHROME1/.test(tags["40,4"]);
  const [center, range] = [n(0x28, 0x1050), n(0x28, 0x1051)], data = parts[0], w = new DataView(data.buffer, data.byteOffset, data.byteLength), frame = width * height * channels * bits / 8;
  return {pages: Math.min(frames, Math.floor(data.length / frame)) || 1, page: f => {
    const raw = bits === 8 ? i => data[f * frame + i] : signed ? i => w.getInt16(f * frame + i * 2, little) : i => w.getUint16(f * frame + i * 2, little);
    if (channels > 1) { const out = new Uint8Array(width * height * 4).fill(255); for (let i = 0; i < width * height; i++) for (let k = 0; k < 3; k++) out[i * 4 + k] = raw(i * channels + k); return {width, height, data: out, note: about}; }
    const picture = range > 0 ? {width, height, data: new Uint8Array(width * height * 4).fill(255)} : spread(width, height, 1, raw);
    if (range > 0) for (let i = 0; i < width * height; i++) picture.data.fill(Math.min(255, Math.max(0, ((raw(i) * slope + base - center) / range + 0.5) * 255)), i * 4, i * 4 + 3);
    if (inverse) for (let i = 0; i < picture.data.length; i++) if (i % 4 < 3) picture.data[i] = 255 - picture.data[i];
    return {...picture, note: about};
  }};
}
const text2 = s => typeof s === "string" ? s.trim() : "";

/** Past a list of things of unknown length, to its end mark. */
function skip(v, at, explicit) {
  let depth = 1;
  while (at + 8 <= v.byteLength && depth) {
    const group = v.getUint16(at, true), element = v.getUint16(at + 2, true);
    if (group === 0xfffe) { const n = v.getUint32(at + 4, true); at += 8; if (element === 0xe0dd) depth--; else if (element === 0xe000 && n !== 0xffffffff) at += n; continue; }
    let n;
    if (explicit) {
      const kind = String.fromCharCode(v.getUint8(at + 4), v.getUint8(at + 5));
      if (/OB|OW|OF|OD|OL|SQ|UC|UN|UR|UT/.test(kind)) { n = v.getUint32(at + 8, true); at += 12; } else { n = v.getUint16(at + 6, true); at += 8; }
    } else { n = v.getUint32(at + 4, true); at += 8; }
    if (n === 0xffffffff) depth++; else at += n;
  }
  return at;
}
