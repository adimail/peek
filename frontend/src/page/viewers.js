// Controls for the video and audio player and for the image viewer.
(() => {
const player = document.querySelector(".player");
if (player) {
  const media = player.querySelector("video, audio");
  const $ = s => player.querySelector(s);
  const seek = $(".seek"), volume = $(".volume"), time = $(".time");
  const clock = s => {
    if (!isFinite(s)) return "0:00";
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = Math.floor(s % 60);
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(sec).padStart(2, "0");
  };
  let dragging = false, idle;
  const paint = () => {
    const d = media.duration || 0;
    if (!dragging) seek.value = d ? media.currentTime / d * 1000 : 0;
    const buffered = media.buffered.length && d ? media.buffered.end(media.buffered.length - 1) / d : 0;
    seek.style.setProperty("--p", seek.value / 10 + "%");
    seek.style.setProperty("--b", buffered * 100 + "%");
    time.textContent = `${clock(media.currentTime)} / ${clock(d)}`;
  };
  const frame = () => { paint(); if (!media.paused) requestAnimationFrame(frame); };
  const sync = () => {
    player.classList.toggle("playing", !media.paused);
    player.classList.toggle("muted", media.muted || !media.volume);
    volume.value = media.muted ? 0 : media.volume;
    volume.style.setProperty("--p", volume.value * 100 + "%");
    wake();
  };
  const wake = () => {
    player.classList.remove("idle");
    clearTimeout(idle);
    if (!media.paused) idle = setTimeout(() => player.classList.add("idle"), 1800);
  };
  const toggle = () => media.paused ? media.play().catch(() => {}) : media.pause();
  const skip = s => { media.currentTime = Math.max(0, media.currentTime + s); paint(); wake(); };
  const actions = {
    play: toggle,
    mute: () => { media.muted = !media.muted; },
    loop: b => { media.loop = !media.loop; (b || $('[data-act=loop]')).classList.toggle("on", media.loop); },
    pip: () => media.requestPictureInPicture?.().catch(() => {}),
    full: () => document.fullscreenElement ? document.exitFullscreen()
                                           : player.requestFullscreen?.().catch(() => {}),
  };
  player.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (b) actions[b.dataset.act](b);
    else if (e.target === media || e.target.closest(".disc")) toggle();
  });
  media.ondblclick = actions.full;
  for (const type of ["timeupdate", "progress", "loadedmetadata", "seeked"]) media.addEventListener(type, paint);
  for (const type of ["play", "pause", "volumechange"]) media.addEventListener(type, sync);
  media.addEventListener("play", frame);
  media.addEventListener("error", () => { $(".nope").hidden = false; });
  seek.oninput = () => {
    dragging = true;
    if (media.duration) media.currentTime = seek.value / 1000 * media.duration;
    paint();
  };
  seek.onchange = () => { dragging = false; };
  volume.oninput = () => { media.volume = +volume.value; media.muted = false; };
  $(".speed").onchange = e => { media.playbackRate = +e.target.value; player.focus(); };
  player.onpointermove = wake;
  addEventListener("keydown", e => {
    if (e.ctrlKey || e.metaKey || e.altKey || ["INPUT", "SELECT"].includes(e.target.tagName)) return;
    const key = {" ": toggle, k: toggle, m: actions.mute, l: () => actions.loop(), f: actions.full,
      i: actions.pip, ArrowLeft: () => skip(-5), ArrowRight: () => skip(5),
      ArrowUp: () => { media.volume = Math.min(1, media.volume + 0.1); },
      ArrowDown: () => { media.volume = Math.max(0, media.volume - 0.1); }}[e.key];
    if (key) { e.preventDefault(); key(); }
  });
  sync();
}

const stage = document.querySelector(".stage.image");
if (stage) {
  const img = stage.querySelector("img"), out = stage.querySelector("output");
  let shown = img, natural = null; // or a canvas, for pictures that picture.js had to read
  let scale = 1, x = 0, y = 0, fitted = true;
  const apply = () => {
    shown.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${scale})`;
    out.textContent = Math.round(scale * 100) + "%";
  };
  const fit = () => {
    const [w, h] = natural ?? [img.naturalWidth || 300, img.naturalHeight || 300];
    scale = Math.min(1, (stage.clientWidth - 40) / w, (stage.clientHeight - 40) / h);
    x = y = 0; fitted = true; apply();
  };
  const zoom = (factor, px = 0, py = 0) => {
    const next = Math.min(32, Math.max(0.02, scale * factor)), k = next / scale;
    x = px - (px - x) * k; y = py - (py - y) * k;
    scale = next; fitted = false; apply();
  };
  const size = stage.appendChild(document.createElement("div"));
  size.className = "status";
  const show = () => {
    fit();
    stage.classList.add("ready");
    const [w, h] = natural ?? [img.naturalWidth, img.naturalHeight];
    if (w) size.textContent = [`${w} × ${h}`, stage.dataset.note].filter(Boolean).join(" · ");
  };
  stage.addEventListener("picture", ({detail: {canvas, width, height, note}}) => {
    const first = shown !== canvas, was = natural;
    shown.replaceWith(canvas);
    shown = canvas;
    natural = [width, height];
    stage.dataset.note = note;
    if (first || was[0] !== width || was[1] !== height) show(); else { apply(); size.textContent = `${width} × ${height} · ${note}`; }
  });
  addEventListener("keydown", e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const kind = {"+": "in", "=": "in", "-": "out", 0: "fit", 1: "one"}[e.key];
    if (kind) stage.querySelector(`[data-zoom=${kind}]`).click();
  });
  if (!stage.dataset.src) img.addEventListener("error", () => {
    const loader = stage.querySelector(".loader");
    loader.classList.add("failed");
    loader.querySelector("span").textContent = "Your browser cannot show this image.";
  });
  img.complete && img.naturalWidth ? show() : img.addEventListener("load", show);
  new ResizeObserver(() => fitted && fit()).observe(stage);
  stage.addEventListener("wheel", e => {
    e.preventDefault();
    stage.classList.remove("ease");
    const r = stage.getBoundingClientRect();
    zoom(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2);
  }, {passive: false});
  stage.onpointerdown = e => {
    if (e.target !== shown) return;
    stage.setPointerCapture(e.pointerId);
    stage.classList.remove("ease");
    const sx = e.clientX - x, sy = e.clientY - y;
    stage.onpointermove = m => { x = m.clientX - sx; y = m.clientY - sy; fitted = false; apply(); };
    stage.onpointerup = stage.onpointercancel = () => { stage.onpointermove = null; };
  };
  stage.querySelector(".tools").onclick = e => {
    const kind = e.target.dataset.zoom;
    stage.classList.add("ease"); // buttons glide, wheel and drag follow the hand
    if (kind === "in") zoom(1.4);
    if (kind === "out") zoom(1 / 1.4);
    if (kind === "fit") fit();
    if (kind === "one") { scale = 1; x = y = 0; fitted = false; apply(); }
  };
}
})();
