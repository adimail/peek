// Drawings and maps on a canvas: drag to move, scroll or pinch to zoom.
import {work} from "./work.js";

const stage = document.getElementById("sheet"), {src, ext, name} = stage.dataset, say = text => { stage.querySelector(".loader span").textContent = text; };
const canvas = stage.querySelector("canvas"), pen = canvas.getContext("2d"), info = stage.querySelector(".status"), out = stage.querySelector("output");

async function start() {
  const {result: d, stop} = await work("drawing", {src, ext}, say);
  stop();
  const [x0, y0, x1, y1] = d.box, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, wide = Math.max(x1 - x0, 1e-9), high = Math.max(y1 - y0, 1e-9);
  // Ready-made paths, in pieces: only those in view are drawn. Coordinates are from the middle, since pictures count in small numbers.
  const unit = 1000 / Math.max(wide, high), pieces = [];
  for (const l of d.layers) {
    const EACH = l.fill ? Infinity : 4000;
    let path = null, many = 0, box;
    const close = () => { if (path) pieces.push({path, box, layer: l}); path = null; };
    for (let i = 0; i + 1 < l.starts.length; i++) {
      if (!path) { path = new Path2D(); many = 0; box = [Infinity, Infinity, -Infinity, -Infinity]; }
      let lastX = NaN, lastY = NaN;
      for (let k = l.starts[i]; k < l.starts[i + 1]; k += 2) {
        const x = (l.xy[k] - cx) * unit, y = (cy - l.xy[k + 1]) * unit;
        if (k === l.starts[i]) path.moveTo(x, y); else if (x !== lastX || y !== lastY) path.lineTo(x, y); else if (l.starts[i + 1] - l.starts[i] === 4) path.lineTo(x + 0.01, y);
        lastX = x; lastY = y;
        if (x < box[0]) box[0] = x; if (y < box[1]) box[1] = y; if (x > box[2]) box[2] = x; if (y > box[3]) box[3] = y;
        many++;
      }
      if (many > EACH || l.fill && many > 20000) close();
    }
    close();
  }
  const hidden = new Set();
  let scale = 1, x = 0, y = 0, dpr = 1, queued = false, fitted = true, W = 0, H = 0, slow = 0, moving = 0;
  const fit = () => { scale = Math.min((W - 60) / (wide * unit), (H - 130) / (high * unit)); x = W / 2; y = (H - 40) / 2; fitted = true; base = scale; };
  let base = 1;
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  function draw() {
    queued = false;
    const began = performance.now(), style = getComputedStyle(stage), ink = style.color, busy = began - moving < 160 && slow > 12;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, canvas.width, canvas.height);
    pen.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * x, dpr * y);
    pen.lineJoin = "round";
    pen.lineCap = d.flat ? "round" : "butt";
    const left = -x / scale, top = -y / scale, right = (W - x) / scale, bottom = (H - y) / scale;
    for (const {path, box, layer} of pieces) {
      if (hidden.has(layer.name) || box[0] > right || box[2] < left || box[1] > bottom || box[3] < top) continue;
      const color = layer.color || ink;
      if (layer.fill && !busy) { pen.globalAlpha = d.flat ? 0.55 : 0.16; pen.fillStyle = color; pen.fill(path, "evenodd"); pen.globalAlpha = 1; }
      pen.strokeStyle = color;
      pen.lineWidth = (layer.name === "line" && d.points ? 2.4 : 1.1) / scale;
      pen.stroke(path);
    }
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (d.points?.length) {
      const seen = new Set();
      pen.fillStyle = "#c0416a";
      pen.beginPath();
      for (let i = 0; i < d.points.length; i += 2) {
        const px = (d.points[i] - cx) * unit * scale + x, py = (cy - d.points[i + 1]) * unit * scale + y;
        if (px < -5 || py < -5 || px > W + 5 || py > H + 5) continue;
        const spot = (px >> 1) * 65536 + (py >> 1); // a thousand points on one spot look like one
        if (seen.has(spot)) continue;
        seen.add(spot);
        pen.moveTo(px + 3.4, py);
        pen.arc(px, py, 3.4, 0, 7);
      }
      pen.fill();
      pen.lineWidth = 1; pen.strokeStyle = "#fff"; pen.stroke();
    }
    if (!busy) words(ink, style.backgroundColor);
    const took = performance.now() - began;
    slow = busy ? slow : took;
    if (busy) { clearTimeout(draw.rest); draw.rest = setTimeout(ask, 180); }
    out.textContent = `${Math.round(scale / base * 100)}%`;
  }
  function words(ink) {
    const taken = [];
    let written = 0;
    for (const t of d.texts) {
      const px = (t.x - cx) * unit * scale + x, py = (cy - t.y) * unit * scale + y;
      if (px < -400 || py < -200 || px > W + 400 || py > H + 200 || written > 3000) continue;
      if (d.flat) {
        const size = t.size * unit * scale;
        if (size < 2.5 || size > 2000) continue;
        pen.save();
        pen.translate(px, py);
        pen.rotate(-t.turn);
        pen.font = `${size * 1.25}px "Instrument Sans", system-ui, sans-serif`;
        pen.fillStyle = t.color || ink;
        pen.textAlign = t.align;
        pen.textBaseline = t.base;
        t.s.split("\n").forEach((s, i) => pen.fillText(s, 0, i * size * 1.6));
        pen.restore();
      } else { // names on a map only where there is room for them
        pen.font = '500 12px "Instrument Sans", system-ui, sans-serif';
        const w = pen.measureText(t.s).width, box = t.area ? [px - w / 2, py - 7, px + w / 2, py + 7] : [px + 7, py - 7, px + 7 + w, py + 7];
        if (t.area && w > t.wide * unit * scale || taken.some(b => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) continue;
        taken.push(box);
        if (taken.length > 400) return;
        pen.textAlign = "left"; pen.textBaseline = "middle";
        pen.lineWidth = 3; pen.strokeStyle = getComputedStyle(document.documentElement).backgroundColor; pen.strokeText(t.s, box[0], py);
        pen.fillStyle = ink; pen.fillText(t.s, box[0], py);
      }
      written++;
    }
  }
  const zoom = (by, px = W / 2, py = H / 2) => { const next = Math.min(base * 20000, Math.max(base * 0.2, scale * by)); x = px - (px - x) * next / scale; y = py - (py - y) * next / scale; scale = next; fitted = false; moving = performance.now(); ask(); };
  new ResizeObserver(() => { W = stage.clientWidth; H = stage.clientHeight; dpr = Math.min(devicePixelRatio, 2); canvas.width = W * dpr; canvas.height = H * dpr; if (fitted) fit(); draw(); }).observe(stage);
  stage.addEventListener("wheel", e => { e.preventDefault(); const r = stage.getBoundingClientRect(); zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : e.deltaMode ? 0.05 : 0.0022)), e.clientX - r.left, e.clientY - r.top); }, {passive: false});
  const fingers = new Map();
  canvas.onpointerdown = e => { canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, [e.clientX, e.clientY]); };
  canvas.onpointermove = e => {
    const old = fingers.get(e.pointerId);
    if (!old) return;
    const others = [...fingers].filter(([id]) => id !== e.pointerId).map(([, p]) => p), now = [e.clientX, e.clientY];
    if (others.length) { const r = stage.getBoundingClientRect(), o = others[0], a = Math.hypot(old[0] - o[0], old[1] - o[1]), b = Math.hypot(now[0] - o[0], now[1] - o[1]); if (a > 5) zoom(b / a, (now[0] + o[0]) / 2 - r.left, (now[1] + o[1]) / 2 - r.top); }
    x += (now[0] - old[0]) / fingers.size;
    y += (now[1] - old[1]) / fingers.size;
    fitted = false;
    moving = performance.now();
    fingers.set(e.pointerId, now);
    ask();
  };
  canvas.onpointerup = canvas.onpointercancel = e => fingers.delete(e.pointerId);
  canvas.ondblclick = e => { const r = stage.getBoundingClientRect(); zoom(2, e.clientX - r.left, e.clientY - r.top); };
  const acts = {in: () => zoom(1.4), out: () => zoom(1 / 1.4), fit: () => { fit(); ask(); }};
  for (const b of stage.querySelectorAll("[data-act]")) b.onclick = acts[b.dataset.act];
  addEventListener("keydown", e => { if (e.metaKey || e.ctrlKey || e.altKey) return; const act = {"+": acts.in, "=": acts.in, "-": acts.out, 0: acts.fit}[e.key]; if (act) act(); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", ask);
  new MutationObserver(ask).observe(document.documentElement, {attributes: true, attributeFilter: ["data-theme"]});
  const names = [...new Set(d.layers.map(l => l.name))];
  if (d.flat && names.length > 1) {
    const box = document.createElement("details");
    box.className = "layers";
    const title = document.createElement("summary");
    title.textContent = `${names.length} layers`;
    box.append(title, ...names.sort((a, b) => a.localeCompare(b, undefined, {numeric: true})).slice(0, 300).map(n => {
      const label = document.createElement("label"), tick = document.createElement("input");
      tick.type = "checkbox";
      tick.checked = true;
      tick.onchange = () => { if (tick.checked) hidden.delete(n); else hidden.add(n); ask(); };
      label.append(tick, n);
      return label;
    }));
    stage.append(box);
  }
  const size = v => +v.toPrecision(4);
  info.textContent = [d.flat ? `${size(wide)} × ${size(high)}${d.unit ? " " + d.unit : ""}` : "", d.about].filter(Boolean).join(" · ");
  stage.classList.add("ready");
}
start().catch(e => { stage.querySelector(".loader").classList.add("failed"); say(`Could not open ${name}: ${e.message}`); });
