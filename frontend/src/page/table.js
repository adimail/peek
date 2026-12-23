// Tables of any length. Only the rows on screen exist, so a billion of them scroll like ten.
import {work} from "./work.js";

const box = document.getElementById("rows"), {src, ext, name, size} = box.dataset, say = text => { box.querySelector(".loader span").textContent = text; };
const ROW = 32, BLOCK = 500, TALLEST = 8e6; // browsers cannot make an element of any height
const make = (tag, props = {}, ...kids) => { const el = Object.assign(document.createElement(tag), props); el.append(...kids); return el; };

async function start() {
  const {result: {sets}, run} = await work("table", {src, ext, size: +size}, say);
  const about = make("span"), pick = make("select", {ariaLabel: "Part of the file"}), bar = make("div", {className: "about"});
  const view = make("div", {className: "view", tabIndex: 0}), room = make("div", {className: "room"}), table = make("table"), head = make("thead"), body = make("tbody");
  if (sets.length > 1) { pick.append(...sets.map((s, i) => new Option(`${s.name} (${s.note})`, i))); bar.append(pick); }
  bar.append(about);
  table.append(head, body);
  room.append(table);
  view.append(room);
  box.append(bar, view);

  let set = 0, blocks = new Map(), asked = 0, shown = "", lines = [];
  const fetchBlock = n => {
    if (blocks.has(n)) { const b = blocks.get(n); blocks.delete(n); blocks.set(n, b); return b; }
    const mine = {rows: null}, of = set;
    blocks.set(n, mine);
    if (blocks.size > 40) blocks.delete(blocks.keys().next().value);
    asked++;
    run({set: of, block: n}).then(r => { mine.rows = r.rows; if (of === set) { shown = ""; draw(); } }, e => { about.textContent = `Could not read these rows: ${e.message}`; });
    return mine;
  };
  /** A row for each line on screen, used again and again. */
  const fit = () => {
    const many = Math.ceil(view.clientHeight / ROW) + 14, wide = sets[set].columns.length + 1;
    while (lines.length < many) { const tr = make("tr", {}, ...Array.from({length: wide}, () => make("td", {}, ""))); lines.push(tr); body.append(tr); }
  };
  function draw() {
    const {rows} = sets[set], tall = rows * ROW, height = Math.min(tall, TALLEST), out = Math.max(1, height - view.clientHeight + ROW);
    const top = view.scrollTop, first = height === tall ? Math.floor(top / ROW) : Math.floor(Math.min(1, top / out) * Math.max(0, rows - view.clientHeight / ROW + 1));
    const from = Math.max(0, first - 6 - (first & 1)), key = `${set} ${from}`;
    table.style.transform = `translateY(${height === tall ? from * ROW : Math.min(top, height - lines.length * ROW) - (first - from) * ROW}px)`;
    if (key === shown) return;
    shown = key;
    let waiting = false;
    lines.forEach((tr, i) => {
      const n = from + i;
      tr.hidden = n >= rows;
      if (tr.hidden) return;
      const data = fetchBlock(Math.floor(n / BLOCK)).rows, row = data?.[n % BLOCK];
      if (data === null) waiting = true;
      for (let c = 0; c < tr.cells.length; c++) {
        const td = tr.cells[c].firstChild, v = row ? row[c] : c ? "" : String(n + 1), text = v === null ? "null" : v;
        if (td.data !== text) td.data = text;
        const none = v === null;
        if ((tr.cells[c].className === "none") !== none) tr.cells[c].className = none ? "none" : "";
      }
    });
    box.classList.toggle("waiting", waiting);
  }
  async function open(n) {
    set = n;
    blocks = new Map();
    shown = "";
    lines = [];
    const {columns, rows, note} = sets[n];
    about.textContent = [`${rows.toLocaleString()} row${rows === 1 ? "" : "s"}`, `${columns.length} column${columns.length === 1 ? "" : "s"}`, sets.length > 1 ? "" : note].filter(Boolean).join(" · ");
    const sample = rows ? (await run({set: n, block: 0})).rows : [];
    if (set !== n) return;
    blocks.set(0, {rows: sample});
    // As wide as what is in the first rows, so that columns stay still while scrolling.
    const width = c => Math.min(360, Math.max(64, 30 + 7.7 * Math.max(...sample.slice(0, 100).map(r => (r[c] ?? "null").length), c ? columns[c - 1].name.length : 1, c ? columns[c - 1].type.length : 1, c ? 1 : String(rows).length)));
    const widths = [0, ...columns.keys()].map((_, i) => Math.round(width(i)));
    head.replaceChildren(make("tr", {}, make("th"), ...columns.map(c => make("th", {title: c.name}, c.name, c.type ? make("small", {}, c.type) : ""))));
    body.replaceChildren();
    table.querySelector("colgroup")?.remove();
    table.prepend(make("colgroup", {}, ...widths.map(w => { const col = make("col"); col.style.width = w + "px"; return col; })));
    table.style.width = widths.reduce((a, b) => a + b, 0) + "px";
    room.style.height = Math.min(rows * ROW, TALLEST) + (columns[0]?.type ? 50 : 34) + "px";
    view.scrollTo(0, 0);
    fit();
    draw();
  }
  let queued = false;
  view.addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; draw(); }); } }, {passive: true});
  new ResizeObserver(() => { if (lines.length) { fit(); shown = ""; draw(); } }).observe(view);
  pick.onchange = () => open(+pick.value).catch(e => { about.textContent = `Could not read this part: ${e.message}`; body.replaceChildren(); });
  await open(0).catch(e => { if (sets.length < 2) throw e; about.textContent = `Could not read this part: ${e.message}`; });
  box.classList.add("ready");
  view.focus({preventScroll: true});
}
start().catch(e => { box.querySelector(".loader").classList.add("failed"); say(`Could not open ${name}: ${e.message}`); });
