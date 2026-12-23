// Shared by the background workers. They read and decode files away from the page,
// so that scrolling and buttons never have to wait.
export const note = text => postMessage({note: text});
export const human = n => n < 1 << 20 ? Math.ceil(n / 1024) + " KB" : (n / (1 << 20)).toFixed(1) + " MB";

/** The whole file, with news about how far along it is. */
export async function load(url, what = "Loading") {
  const response = await fetch(url);
  if (!response.ok) throw new Error("the file could not be read");
  const total = +response.headers.get("Content-Length");
  if (!total || total < 4 << 20) return response.arrayBuffer();
  const all = new Uint8Array(total), reader = response.body.getReader();
  let at = 0, told = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    if (at + value.length > total) throw new Error("the file changed while it was read");
    all.set(value, at);
    at += value.length;
    if (performance.now() - told > 120) { told = performance.now(); note(`${what} ${Math.round(at / total * 100)}%`); }
  }
  return all.buffer.slice(0, at);
}

/** Part of a file, without reading the rest. */
export async function slice(url, start, end) {
  const response = await fetch(url, {headers: {Range: `bytes=${start}-${end - 1}`}});
  if (response.status !== 206 && response.status !== 200) throw new Error("the file could not be read");
  return response.arrayBuffer();
}

/** For Emscripten modules: compiles the decoder while it is still arriving. */
export const wasm = url => (imports, done) => {
  WebAssembly.instantiateStreaming(fetch(url), imports).then(r => done(r.instance, r.module), e => postMessage({error: e.message}));
  return {};
};

/** Runs one job: gets a message, answers with a result and hands over its arrays. */
export function serve(job) {
  onmessage = async ({data}) => {
    try {
      const result = await job(data), hand = new Set();
      const collect = v => {
        if (ArrayBuffer.isView(v)) hand.add(v.buffer);
        else if (typeof ImageBitmap !== "undefined" && v instanceof ImageBitmap) hand.add(v);
        else if (Array.isArray(v)) { if (typeof v[0] === "object") v.forEach(collect); }
        else if (v && typeof v === "object" && !(v instanceof Blob)) Object.values(v).forEach(collect);
      };
      collect(result);
      postMessage({id: data.id, result}, [...hand]);
    } catch (e) { postMessage({id: data.id, error: String(e?.message ?? e)}); }
  };
}

/** Files inside a zip, as {name: () => Promise<Uint8Array>}. */
export function unzip(buffer) {
  const v = new DataView(buffer), files = {};
  let end = buffer.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");
  let at = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    const method = v.getUint16(at + 10, true), size = v.getUint32(at + 20, true), start = v.getUint32(at + 42, true);
    const [n, extra, comment] = [28, 30, 32].map(o => v.getUint16(at + o, true));
    files[new TextDecoder().decode(new Uint8Array(buffer, at + 46, n))] = async () => {
      const body = start + 30 + v.getUint16(start + 26, true) + v.getUint16(start + 28, true);
      const packed = new Uint8Array(buffer, body, size);
      if (!method) return packed.slice();
      return new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    };
    at += 46 + n + extra + comment;
  }
  return files;
}
