// Runs in every preview: announces the file, reloads on change, streams the rest
// of large files, draws diagrams, and handles copying.
import {ago, exactly} from "../shared/ago";
import type {FromPage, Look, ToPage} from "../shared/messages";

const script = document.currentScript as HTMLScriptElement;
const {rel = "", version, api = "", view = "preview", kind = "html", size = "", edited = "", chunks, mermaid: mermaidUrl, source: sourceUrl, every, key} = script.dataset;
const nonce = script.nonce;
script.remove(); // style sheets, say of a diagram, could read the addresses in its attributes
const framed = window.parent !== window;
const rendered = kind !== "html"; // one of our pages, not the user's own HTML
const root = document.documentElement;
const tell = (message: FromPage) => { if (framed) parent.postMessage({...message, by: key}, "*"); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const still = matchMedia("(prefers-reduced-motion: reduce)");
const frame = () => new Promise(r => { requestAnimationFrame(r); setTimeout(r, 100); });

/* ---- The rest of a large file ---- */

const EAGER = 240; // chunks loaded without scrolling, so that End and find-in-page work for most files
const KEEP = 120;  // chunks kept on each side of the view in files longer than that
const stream = document.getElementById("stream")!;
let next = 1, more = !!chunks && !!stream, loading: Promise<void> | null = null, ahead: Promise<string> | null = null, misses = 0;
let spinner: HTMLElement | null = null;

const chunk = (n: number) => fetch(chunks! + n).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.text(); });

function loadMore() {
  return loading ??= (async () => {
    try {
      const html = await (ahead ?? chunk(next));
      ahead = null;
      misses = 0;
      if (!html) { more = false; spinner?.remove(); return; }
      stream.insertAdjacentHTML("beforeend", html);
      next++;
      ahead = chunk(next); // on its way while this one is drawn
      ahead.catch(() => {});
    } catch { ahead = null; await sleep(Math.min(1000 * 2 ** misses++, 15_000)); } finally { loading = null; }
  })();
}

const nearEnd = () => scrollY + innerHeight * 4 > root.scrollHeight && !stream.closest("details:not([open])");
let filling = false;
async function fill() {
  if (filling) return;
  filling = true;
  while (more && nearEnd()) { await loadMore(); await frame(); } // at most one a frame
  filling = false;
}

/** Chunks far from the view give their memory back, and are fetched again on the way back. */
const fetching = new Set<Element>();
async function refill(el: HTMLElement, n: number) {
  if (!("empty" in el.dataset) || fetching.has(el)) return;
  fetching.add(el);
  try {
    const box = document.createElement("template");
    box.innerHTML = await chunk(n);
    el.replaceChildren(...box.content.firstElementChild!.childNodes);
    el.style.height = "";
    delete el.dataset.empty;
  } catch {} finally { fetching.delete(el); }
}
function tidy(resting: boolean) {
  if (next <= EAGER || kind === "doc") return;
  const all = stream.children as HTMLCollectionOf<HTMLElement>;
  let low = 0, high = all.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (all[middle].getBoundingClientRect().top <= 0) low = middle; else high = middle - 1;
  }
  for (let i = Math.max(0, low - 12); i < Math.min(all.length, low + 13); i++) refill(all[i], i);
  if (!resting) return;
  const far = [...all].filter((el, i) => Math.abs(i - low) > KEEP && !("empty" in el.dataset)).map(el => ({el, height: el.offsetHeight}));
  for (const {el, height} of far) {
    el.style.height = height + "px";
    el.dataset.empty = "";
    el.replaceChildren();
  }
}

if (more) {
  spinner = document.createElement("div");
  spinner.className = "more";
  spinner.innerHTML = "<i></i>Loading more";
  stream.after(spinner);
  let scrolled = 0, rest = 0, queued = false, hurry = false;
  addEventListener("scroll", () => {
    scrolled = performance.now();
    clearTimeout(rest);
    rest = window.setTimeout(tidy, 400, true);
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; tidy(false); fill(); });
  }, {passive: true});
  addEventListener("resize", fill, {passive: true});
  addEventListener("toggle", fill, true); // a list that was folded away
  addEventListener("keydown", e => { if (e.key === "End" || ((e.metaKey || e.ctrlKey) && /^[fa]$/i.test(e.key))) hurry = true; });
  const quiet = window.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 60));
  const trickle = async () => {
    if (!more || next > EAGER) return;
    const began = performance.now();
    if (!document.hidden && began - scrolled > 400) await loadMore();
    // Mostly pauses, so that a slow computer stays free for other things.
    setTimeout(() => quiet(trickle), hurry ? 0 : Math.max(60, (performance.now() - began) * 3));
  };
  fill().then(() => { if (kind === "code") quiet(trickle); });
}

/* ---- Diagrams: a big library, fetched only when needed and after first paint ---- */

let drawn: Promise<unknown> = Promise.resolve();
const diagrams = [...document.querySelectorAll<HTMLElement>("pre.mermaid")];
const sources = new Map(diagrams.map(el => [el, el.textContent ?? ""]));

async function draw() {
  const {mermaid} = window as any;
  const dark = getComputedStyle(root).colorScheme === "dark"
    || (getComputedStyle(root).colorScheme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  mermaid.initialize({startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true,
    // What a diagram may not set for itself. Its own CSS could look at the page around it.
    secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "suppressErrorRendering", "maxEdges", "themeCSS"], theme: dark ? "dark" : "neutral",
    fontFamily: '"Instrument Sans", system-ui, sans-serif',
    themeVariables: {edgeLabelBackground: dark ? "#121615" : "#fdfefd"}});
  // Only style sheets with the page's nonce count, so Mermaid's get it.
  const make = document.createElement;
  document.createElement = function (this: Document, name: string, options?: ElementCreationOptions) {
    const el = make.call(document, name, options);
    if (name === "style") el.nonce = nonce;
    return el;
  } as typeof make;
  try {
    for (const [i, el] of diagrams.entries()) {
      try {
        const {svg} = await mermaid.render("diagram-" + i, sources.get(el)!);
        el.innerHTML = svg.replace("<style", `<style nonce="${nonce}"`);
        el.dataset.processed = "true";
        el.classList.remove("failed");
      } catch { el.classList.add("failed"); el.textContent = sources.get(el)!; }
      await frame();
    }
  } finally { document.createElement = make; }
}
if (mermaidUrl) {
  drawn = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = mermaidUrl;
    s.nonce = nonce;
    s.onload = () => resolve();
    s.onerror = reject;
    document.head.append(s);
  }).then(draw).catch(() => diagrams.forEach(el => el.classList.add("failed")));
}

/* ---- A line at the bottom, for news about the whole page ---- */

let strip: HTMLElement | null = null, fading = 0;
/** Stays until it is told to go, unless there is a time. */
function notice(text: string, time = 0) {
  clearTimeout(fading);
  if (!text) { strip?.remove(); strip = null; return; }
  if (!strip) {
    strip = document.createElement("p");
    strip.className = "notice";
    strip.setAttribute("role", "status");
    document.body.append(strip);
  }
  strip.textContent = text;
  if (time) fading = window.setTimeout(notice, time, "");
}

/* ---- Copying ---- */

async function write(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  // The modern API can be refused inside a sandbox; this one is not.
  const area = document.createElement("textarea");
  area.value = text;
  area.style.cssText = "position:fixed;opacity:0";
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  return ok;
}

let markdown: Promise<string[]> | null = null;
const markdownLines = () => markdown ??= fetch(sourceUrl!).then(r => {
  if (!r.ok) throw new Error(String(r.status));
  return r.text();
}).then(t => t.split(/\r\n?|\n/)).catch(e => { markdown = null; throw e; });

const cell = (el: Element) => (el as HTMLElement).innerText.trim().replace(/\s+/g, " ");
async function textFor(button: HTMLElement) {
  const block = button.parentElement!;
  switch (button.dataset.copy) {
    case "mermaid": return sources.get(block.querySelector<HTMLElement>("pre")!) ?? "";
    case "table": // tabs, so it pastes into a spreadsheet as cells
      return [...block.querySelectorAll("tr")].map(tr => [...tr.children].map(cell).join("\t")).join("\n");
    case "section":
      return (await markdownLines()).slice(+button.dataset.from!, +button.dataset.to!).join("\n").trim() + "\n";
    default: return block.querySelector("pre")!.textContent ?? "";
  }
}

const flash = (el: HTMLElement) => {
  const {title} = el;
  el.classList.add("copied");
  if (el.dataset.copy) el.title = el.ariaLabel = "Copied";
  setTimeout(() => {
    el.classList.remove("copied");
    if (el.dataset.copy) el.title = el.ariaLabel = title === "Copied" ? "Copy" : title;
  }, 1300);
};
/** When the browser refuses, the text is at least selected. */
const select = (el: Element) => {
  getSelection()?.selectAllChildren(el);
  notice(`Couldn’t copy, so the text is selected. Press ${/Mac|iP/.test(navigator.platform) ? "⌘C" : "Ctrl+C"} to copy it.`, 6000);
};

if (rendered) {
  for (const b of document.querySelectorAll<HTMLElement>("[data-copy]")) b.ariaLabel = b.title;
  // Have the source ready, so copying a section happens within the click.
  if (sourceUrl) addEventListener("pointerover", e => {
    if ((e.target as Element).closest?.("h1,h2,h3,h4,h5,h6")) markdownLines().catch(() => {});
  }, {passive: true});

  /** The place that a link points to, which may still have to arrive. */
  const find = async (id: string) => {
    while (!document.getElementById(id) && more) await loadMore();
    return document.getElementById(id);
  };
  addEventListener("click", async e => {
    const target = e.target as Element;
    const button = target.closest<HTMLElement>("[data-copy]");
    if (button) {
      if (button.classList.contains("copied")) return;
      const text = await textFor(button).catch(() => null);
      if (text === null) notice("Couldn’t copy this section, because its file can’t be read just now.", 4000);
      else if (await write(text)) flash(button);
      else select(button.parentElement!);
      return;
    }
    const code = target.closest<HTMLElement>(".markdown-body :not(pre) > code");
    if (code && !target.closest("a, summary") && !String(getSelection())) {
      if (await write(code.textContent ?? "")) flash(code); else select(code);
      return;
    }
    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin) {
      if (framed) { link.target = "_blank"; link.rel = "noopener"; }
    } else if (url.pathname === location.pathname && url.hash) {
      e.preventDefault();
      const id = decodeURIComponent(url.hash.slice(1));
      const to = await find(id);
      // Gliding shows which way it went. From far away it would only take time.
      const near = !!to && Math.abs(to.getBoundingClientRect().top) < innerHeight * 2.5;
      to?.scrollIntoView({behavior: near && !still.matches && !more ? "smooth" : "auto"});
    } else if (framed) {
      e.preventDefault();
      tell({peek: "open", href: url.href});
    }
  });
}

/* ---- Folders say when each file was edited, and downloads that they begin ---- */

const times = [...document.querySelectorAll<HTMLElement>("time[data-at]")];
const tellTimes = () => { for (const el of times) { const at = +el.dataset.at!; el.textContent = ago(at); el.title = exactly(at); } };
if (times.length) {
  tellTimes();
  setInterval(() => { if (!document.hidden) tellTimes(); }, 30_000);
}
const download = document.querySelector<HTMLElement>(".sharebar .download");
download?.addEventListener("click", () => { // the browser may take a while to say anything itself
  const label = download.textContent;
  if (download.classList.contains("busy")) return;
  download.style.minWidth = download.offsetWidth + "px";
  download.classList.add("busy");
  download.textContent = "Starting…";
  setTimeout(() => { download.classList.remove("busy"); download.textContent = label; }, 2000);
});

/* ---- Contents: a marker at the current heading ---- */

const toc = document.querySelector<HTMLElement>("nav.toc");
if (toc) {
  const marker = toc.appendChild(document.createElement("i"));
  const links = [...toc.querySelectorAll("a")], find = () => links.flatMap(a => {
    const heading = document.getElementById(decodeURIComponent(a.hash.slice(1)));
    return heading ? [{a, heading, part: heading.closest(".part")}] : [];
  });
  let pairs = find(), known = next;
  // Asking where a heading is makes the browser lay out its part, so go by the part when that is enough.
  const above = ({heading, part}: typeof pairs[0]) => {
    const box = part?.getBoundingClientRect();
    if (box && (box.top >= 120 || box.bottom < 120)) return box.top < 120;
    return heading.getBoundingClientRect().top < 120;
  };
  let at: HTMLElement | null = null, queued = false;
  const spy = () => {
    queued = false;
    if (known !== next) { known = next; pairs = find(); } // more of the book has arrived
    let low = 0, high = pairs.length - 1; // headings are in order, so search by halves
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (above(pairs[middle])) low = middle; else high = middle - 1;
    }
    const a = pairs[low]?.a;
    if (!a || a === at) return;
    at?.classList.remove("on");
    at = a;
    a.classList.add("on");
    marker.style.translate = `0 ${a.offsetTop + 4}px`;
    marker.style.height = `${a.offsetHeight - 8}px`;
    if (a.offsetTop < toc.scrollTop || a.offsetTop + a.offsetHeight > toc.scrollTop + toc.clientHeight)
      toc.scrollTop = a.offsetTop - toc.clientHeight / 2;
  };
  addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(spy); } }, {passive: true});
  spy();
}

/* ---- Talking to the app ---- */

if (framed) {
  addEventListener("message", async (e: MessageEvent<ToPage>) => {
    if (e.source !== parent || !e.data) return;
    if ("peekScroll" in e.data && typeof e.data.peekScroll === "number") {
      const y = e.data.peekScroll;
      await drawn;
      while (more && root.scrollHeight < y + innerHeight) await loadMore();
      scrollTo({top: y, behavior: "instant"});
      await frame();
      tell({peek: "settled"});
    } else if ("peekLook" in e.data && rendered) {
      const look: Look = e.data.peekLook, repaint = root.dataset.theme !== look.theme;
      root.dataset.theme = look.theme;
      root.dataset.font = look.font;
      root.dataset.wide = String(look.wide);
      root.style.setProperty("--size", look.size + "px");
      if (repaint && mermaidUrl) drawn = drawn.then(draw).catch(() => {});
    }
  });
  addEventListener("keydown", e => {
    const combo = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && ["b", "k"].includes(e.key);
    const typing = (e.target as Element).closest?.("input, textarea, select, [contenteditable]");
    if (combo || (rendered && kind !== "full" && ["/", "?", "s"].includes(e.key) && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)) {
      e.preventDefault();
      tell({peek: "key", key: e.key});
    }
  });
  let resting = 0;
  addEventListener("scroll", () => {
    clearTimeout(resting);
    resting = window.setTimeout(() => tell({peek: "scroll", y: scrollY}), 120);
  }, {passive: true});
  tell({peek: "ready", rel, view: view as "preview" | "diff", kind, size, edited});
  frame().then(frame).then(() => tell({peek: "painted"}));
}

/* ---- Live reload ---- */

(async () => {
  const usual = +every! || (view === "diff" ? 1500 : 700), opened = performance.now();
  let took = 0, lost = 0, away = false;
  for (;;) {
    // Slower for what takes long to check, for files that lie untouched, and while there is no answer.
    const pause = Math.max(performance.now() - opened > 120_000 ? usual * 2 : usual, took * 20);
    await sleep(Math.min(pause * 2 ** lost, 15_000));
    if (document.hidden) continue;
    if (!framed && rendered && (lost > 1 || away)) notice((away = lost > 1) ? root.classList.contains("shared")
      ? "Can’t reach the computer that shared this. It may have stopped sharing, or be on another network. We’ll keep trying."
      : "peek has stopped, so this page isn’t updating. Run it again in your terminal to carry on." : "");
    try {
      const began = performance.now(), response = await fetch(api), now = await response.text();
      took = performance.now() - began;
      lost = response.ok || response.status === 404 ? 0 : lost + 1; // 404: gone for a moment, as when an editor saves
      if (!response.ok || now === version) continue;
      if (!framed) return location.reload();
      tell({peek: "changed", y: scrollY}); // the app swaps in the new version without a flash
      await sleep(3000);
    } catch { lost++; }
  }
})();
