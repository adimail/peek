(() => {
const {prefix, tree: treeUrl, diff: diffUrl, start} = document.currentScript.dataset;
const $ = id => document.getElementById(id);
const box = $("tree"), find = $("find"), frame = document.querySelector("iframe");
const all = s => [...box.querySelectorAll(s)];
let last = null, saved = null, current = "", reloading = null;
let mode = "preview", changes = new Map(), tab = "files";
const fileUrl = rel => prefix + rel.split("/").map(encodeURIComponent).join("/");

const store = {
  get(k) { try { return localStorage.getItem("peek." + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("peek." + k, v); } catch {} },
};

function highlight(reveal) {
  let hit = null;
  for (const a of $("changes").querySelectorAll("a"))
    a.classList.toggle("on", a.dataset.rel === current && (a.dataset.rel !== "" || mode === "diff"));
  for (const el of all("a.file, details")) {
    const on = el.dataset.rel === current;
    const target = el.tagName === "A" ? el : el.firstElementChild;
    if (el.tagName === "A") target.classList.toggle("on", on);
    if (on) hit = el;
  }
  if (!hit || !reveal) return;
  for (let d = hit.parentElement.closest("details"); d; d = d.parentElement.closest("details"))
    d.open = true;
  hit.scrollIntoView({block: "nearest"});
}

function select(rel, view = "preview") {
  current = rel;
  mode = view;
  const parts = rel.split("/"), name = parts.pop();
  const bold = document.createElement("b");
  bold.textContent = name || (view === "diff" ? "All changes" : "");
  $("crumbs").replaceChildren(parts.map(p => p + " / ").join(""), bold);
  $("actions").hidden = !rel || changes.get(rel) === "D";
  $("a-down").href = fileUrl(rel) + "?download=1";
  document.body.classList.remove("loading");
  const hash = (view === "diff" ? "diff:" : "") + rel;
  history.replaceState(null, "", hash ? "#" + encodeURIComponent(hash) : location.pathname);
  showModes();
  highlight(true);
}

// The Preview / Diff switch appears only for files with changes.
function showModes() {
  const letter = changes.get(current);
  $("modes").hidden = !letter || letter === "D";
  $("m-preview").classList.toggle("on", mode === "preview");
  $("m-diff").classList.toggle("on", mode === "diff");
}

function showTab(name) {
  tab = name;
  $("tree").hidden = name !== "files";
  $("changes").hidden = name !== "changes";
  $("tab-files").classList.toggle("on", name === "files");
  $("tab-changes").classList.toggle("on", name === "changes");
  $("fold").hidden = name !== "files";
  filter();
}

function listChanges(list) {
  $("tabs").hidden = list === null;
  changes = new Map(list || []);
  $("count").textContent = changes.size || "";
  const link = (rel, label, folder, letter) => {
    const a = document.createElement("a");
    a.className = "file";
    a.href = diffUrl + encodeURIComponent(rel);
    a.target = "view";
    a.dataset.rel = rel;
    a.dataset.ext = label.split(".").pop().toLowerCase();
    if (letter) a.dataset.git = letter;
    const small = document.createElement("small");
    small.textContent = folder;
    a.append(label, small);
    a.onclick = () => select(rel, "diff");
    return a;
  };
  const items = [...changes].map(([rel, letter]) => {
    const parts = rel.split("/"), name = parts.pop();
    return link(rel, name, parts.join("/"), letter);
  });
  if (items.length) items.unshift(link("", "All changes", ""));
  else {
    const none = document.createElement("div");
    none.className = "none";
    none.textContent = "Nothing to commit";
    items.push(none);
  }
  $("changes").replaceChildren(...items);
  filter();
  showModes();
}

function filter() {
  const q = find.value.toLowerCase(), folders = all("details");
  for (const a of $("changes").querySelectorAll("a"))
    a.hidden = !!q && !a.dataset.rel.toLowerCase().includes(q);
  if (q && !saved) saved = new Set(folders.filter(d => d.open).map(d => d.dataset.rel));
  for (const li of all("li").reverse()) {
    const a = li.querySelector(":scope > a");
    li.hidden = !!q && !(a ? a.textContent.toLowerCase().includes(q)
                           : li.querySelector("li:not([hidden])"));
  }
  if (q) folders.forEach(d => d.open = true);
  else if (saved) { folders.forEach(d => d.open = saved.has(d.dataset.rel)); saved = null; highlight(true); }
}

async function refresh() {
  try {
    const r = await fetch(treeUrl), text = await r.text();
    if (r.ok && text !== last) {
      const first = last === null;
      const open = new Set(all("details[open]").map(d => d.dataset.rel));
      last = text;
      const data = JSON.parse(text);
      box.innerHTML = data.tree;
      listChanges(data.changes);
      all("details").forEach(d => d.open = open.has(d.dataset.rel));
      filter();
      highlight(first);
    }
  } catch {}
  setTimeout(refresh, 2000);
}

const toggle = () => store.set("closed", document.body.classList.toggle("closed") ? "1" : "");
$("hide").onclick = $("show").onclick = toggle;
$("fold").onclick = () => all("details").forEach(d => d.open = false);
find.oninput = filter;
box.onclick = e => { const a = e.target.closest("a.file"); if (a) select(a.dataset.rel); };
$("tab-files").onclick = () => showTab("files");
$("tab-changes").onclick = () => {
  showTab("changes");
  if (changes.size) { select("", "diff"); frame.src = diffUrl; }
};
$("m-diff").onclick = () => { select(current, "diff"); frame.src = diffUrl + encodeURIComponent(current); };
$("m-preview").onclick = () => { select(current); frame.src = fileUrl(current); };

addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key === "b") { e.preventDefault(); toggle(); }
  else if (e.key === "/" && document.activeElement !== find) { e.preventDefault(); find.focus(); }
});
// Pages in the preview report which file they are, so following links moves the highlight.
addEventListener("message", e => {
  if (e.source !== frame.contentWindow || !e.data) return;
  if (typeof e.data.peekReload === "string") reloading = e.data;
  if (typeof e.data.peek === "string") {
    select(e.data.peek, e.data.view);
    if (reloading?.peekReload === e.data.peek)
      frame.contentWindow.postMessage({peekScroll: Number(reloading.y)}, "*");
    reloading = null;
  }
  if (e.data.peekKey === "b") toggle();
});

const setWidth = w => document.documentElement.style.setProperty("--w", w + "px");
$("drag").onpointerdown = e => {
  e.target.setPointerCapture(e.pointerId);
  document.body.classList.add("dragging");
  e.target.onpointermove = m => {
    const w = Math.min(Math.max(m.clientX, 160), innerWidth * 0.6);
    setWidth(w); store.set("width", w);
  };
  e.target.onpointerup = () => {
    e.target.onpointermove = null;
    document.body.classList.remove("dragging");
  };
};

if (store.get("width")) setWidth(store.get("width"));
if (store.get("closed")) document.body.classList.add("closed");
// A thin progress bar while the next preview loads.
const loading = () => document.body.classList.add("loading");
frame.addEventListener("load", () => document.body.classList.remove("loading"));
for (const id of ["tree", "changes", "modes"])
  $(id).addEventListener("click", e => { if (e.target.closest("a.file, #modes button")) loading(); });

const toast = document.createElement("div");
toast.id = "toast";
document.body.append(toast);
let toastTimer;
const say = text => {
  toast.textContent = text;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 1200);
};
$("actions").hidden = true;
$("a-copy").onclick = () => navigator.clipboard.writeText(current).then(
  () => say("Path copied"), () => say("Could not copy"));
$("a-reload").onclick = () => {
  loading();
  frame.src = mode === "diff" ? diffUrl + encodeURIComponent(current) : fileUrl(current) + "?t=" + Date.now();
};
$("a-raw").onclick = () => window.open(fileUrl(current), "_blank", "noopener");

// Up and down move through the visible files.
addEventListener("keydown", e => {
  if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
  const list = $(tab === "files" ? "tree" : "changes");
  const items = [...list.querySelectorAll("a.file, summary")].filter(el => el.checkVisibility());
  const at = items.indexOf(document.activeElement);
  const next = items[at < 0 ? 0 : Math.min(Math.max(at + (e.key === "ArrowDown" ? 1 : -1), 0), items.length - 1)];
  if (next) { e.preventDefault(); next.focus(); }
});

// Restore what was open after a browser reload.
const wanted = decodeURIComponent(location.hash.slice(1));
if (wanted.startsWith("diff:")) {
  showTab("changes");
  frame.src = diffUrl + encodeURIComponent(wanted.slice(5));
} else if (wanted) {
  const root = decodeURIComponent(treeUrl.split("?path=")[1]);
  frame.src = fileUrl(root === "." ? wanted : wanted.slice(root.length + 1));
} else if (start === "changes") {
  showTab("changes");
  frame.src = diffUrl;
}
refresh();
})();
