// Runs in every preview: announces the file, reloads on change, streams the rest
// of large files, draws diagrams, and handles copying.
import type {FromPage, Look, ToPage} from "../shared/messages";

const script = document.currentScript as HTMLScriptElement;
const {rel = "", version, api = "", view = "preview", kind = "html", size = "", chunks, mermaid: mermaidUrl, source: sourceUrl, every} = script.dataset;
const nonce = script.nonce;
const framed = window.parent !== window;
const rendered = kind !== "html"; // one of our pages, not the user's own HTML
const root = document.documentElement;
const tell = (message: FromPage) => { if (framed) parent.postMessage(message, "*"); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/* ---- The rest of a large file ---- */

const stream = document.getElementById("stream");
let next = 1, more = !!chunks && !!stream, loading: Promise<void> | null = null;

function loadMore() {
  return loading ??= (async () => {
    try {
      const response = await fetch(chunks! + next);
      const html = response.ok ? await response.text() : "";
      if (!html) { more = false; spinner?.remove(); return; }
      stream!.insertAdjacentHTML("beforeend", html);
      next++;
    } catch { await sleep(1000); } finally { loading = null; }
  })();
}

let spinner: HTMLElement | null = null;
const nearEnd = () => scrollY + innerHeight * 4 > root.scrollHeight;
async function fill() {
  while (more && nearEnd()) await loadMore();
}
if (more) {
  spinner = document.createElement("div");
  spinner.className = "more";
  spinner.innerHTML = "<i></i>Loading more";
  stream!.after(spinner);
  addEventListener("scroll", fill, {passive: true});
  addEventListener("resize", fill, {passive: true});
  // The End key and select-all mean the whole file, so keep going in quiet moments.
  // Off-screen chunks cost no layout; tables do, so those load only on scroll.
  const quiet = window.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 60));
  const trickle = async () => {
    if (!more || next > 60) return;
    if (!document.hidden) await loadMore();
    quiet(trickle);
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
  mermaid.initialize({startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "neutral",
    fontFamily: '"Instrument Sans", system-ui, sans-serif',
    themeVariables: {edgeLabelBackground: dark ? "#121615" : "#fdfefd"}});
  for (const el of diagrams) {
    el.removeAttribute("data-processed");
    el.textContent = sources.get(el)!;
    try { await mermaid.run({nodes: [el]}); }
    catch { el.classList.add("failed"); el.textContent = sources.get(el)!; }
  }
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

const flash = (el: Element) => {
  el.classList.add("copied");
  setTimeout(() => el.classList.remove("copied"), 1300);
};

if (rendered) {
  for (const b of document.querySelectorAll<HTMLElement>("[data-copy]")) b.ariaLabel = b.title;
  // Have the source ready, so copying a section happens within the click.
  if (sourceUrl) addEventListener("pointerover", e => {
    if ((e.target as Element).closest?.("h1,h2,h3,h4,h5,h6")) markdownLines().catch(() => {});
  }, {passive: true});

  addEventListener("click", async e => {
    const target = e.target as Element;
    const button = target.closest<HTMLElement>("[data-copy]");
    if (button) {
      if (await textFor(button).then(write, () => false)) flash(button);
      return;
    }
    const code = target.closest(".markdown-body :not(pre) > code");
    if (code && !target.closest("a, summary") && !String(getSelection())) {
      if (await write(code.textContent ?? "")) flash(code);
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
      document.getElementById(id)?.scrollIntoView({behavior: calm ? "auto" : "smooth"});
    } else if (framed) {
      e.preventDefault();
      tell({peek: "open", href: url.href});
    }
  });
}

/* ---- Contents: a marker that glides to the current heading ---- */

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const toc = document.querySelector<HTMLElement>("nav.toc");
if (toc) {
  const marker = toc.appendChild(document.createElement("i"));
  const pairs = [...toc.querySelectorAll("a")].flatMap(a => {
    const heading = document.getElementById(decodeURIComponent(a.hash.slice(1)));
    return heading ? [{a, heading}] : [];
  });
  let at: HTMLElement | null = null, queued = false;
  const spy = () => {
    queued = false;
    let low = 0, high = pairs.length - 1; // headings are in order, so search by halves
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (pairs[middle].heading.getBoundingClientRect().top < 120) low = middle; else high = middle - 1;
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
  tell({peek: "ready", rel, view: view as "preview" | "diff", kind, size});
}

/* ---- Live reload ---- */

(async () => {
  for (;;) {
    await sleep(+every! || (view === "diff" ? 1500 : 700));
    if (document.hidden) continue;
    try {
      const response = await fetch(api);
      if (response.ok && await response.text() === version) continue;
      if (!framed) return location.reload();
      tell({peek: "changed", y: scrollY}); // the app swaps in the new version without a flash
      await sleep(3000);
    } catch {}
  }
})();
