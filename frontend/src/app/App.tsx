import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import type {PointerEvent} from "react";
import {flushSync} from "react-dom";
import {Appearance} from "./Appearance";
import {FileIcon, Icon} from "./icons";
import type {IconName} from "./icons";
import {api, calm, config, copyText, fileUrl, listFiles, parents, pathParam, placeFromHash, placeHash, samePlace, savePrefs} from "./lib";
import type {Node, Place, Prefs, TreeData} from "./lib";
import {Palette} from "./Palette";
import {Preview} from "./Preview";
import type {PageInfo, PreviewHandle} from "./Preview";
import {Tree} from "./Tree";

const mac = /Mac|iP/.test(navigator.platform);
const mod = mac ? "⌘" : "Ctrl ";
const none = new Map<string, string>();

/** Asks for the tree again and again, but gets an answer in full only when it changed. */
function useTree() {
  const [nodes, setNodes] = useState<Node[] | null>(null);
  const [changes, setChanges] = useState<Map<string, string> | null>(null);
  useEffect(() => {
    let digest = "", timer = 0, stopped = false, busy = false;
    const refresh = async () => {
      if (busy || stopped) return;
      busy = true;
      clearTimeout(timer);
      const began = performance.now();
      try {
        const r = await fetch(`${api}tree?path=${pathParam(config.folder || ".")}&known=${digest}`);
        const data: TreeData = await r.json();
        if (data.tree) {
          digest = data.digest;
          setNodes(data.tree);
          setChanges(data.changes ? new Map(data.changes) : null);
        }
      } catch {}
      busy = false;
      // Big trees take longer to read, so ask for them less often.
      if (!document.hidden) timer = window.setTimeout(refresh, Math.max(2000, (performance.now() - began) * 12));
    };
    const back = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", back);
    refresh();
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", back); };
  }, []);
  return {nodes, changes};
}

function Tool({icon, label, onClick, done}: {icon: IconName; label: string; onClick: () => void; done?: boolean}) {
  return (
    <button className={"tool" + (done ? " done" : "")} title={label} aria-label={label} onClick={onClick}>
      <Icon name={icon}/>{done !== undefined && <Icon name="check" className="tick"/>}
    </button>
  );
}

export function App() {
  const {nodes, changes} = useTree();
  const [prefs, setPrefs] = useState<Prefs>(config.prefs);
  const [place, setPlace] = useState<Place>({rel: config.start, view: "preview"});
  const [info, setInfo] = useState<PageInfo>({kind: "", size: ""});
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<"files" | "changes">("files");
  const [palette, setPalette] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [copied, setCopied] = useState("");
  const [toast, setToast] = useState("");
  const preview = useRef<PreviewHandle>(null);
  const find = useRef<HTMLInputElement>(null), app = useRef<HTMLDivElement>(null), stage = useRef<HTMLElement>(null);
  const files = useMemo(() => nodes ? listFiles(nodes) : [], [nodes]);
  const letters = changes ?? none;
  const here = useRef(place);
  here.current = place;

  /* Moving between files */

  const settle = useCallback((next: Place) => {
    here.current = next;
    setPlace(next);
    setOpen(old => {
      const missing = parents(next.rel).filter(p => !old.has(p));
      return missing.length ? new Set([...old, ...missing]) : old;
    });
    if (next.rel && !next.rel.endsWith("/")) setRecent(old => [next.rel, ...old.filter(r => r !== next.rel)].slice(0, 12));
  }, []);

  const go = useCallback((next: Place, how: "push" | "replace" = "push", scroll?: number) => {
    const same = samePlace(next, here.current);
    history[how === "push" && !same ? "pushState" : "replaceState"](null, "", placeHash(next) || location.pathname);
    settle(next);
    preview.current!.show(next, {scroll});
  }, [settle]);

  const openFile = useCallback((rel: string, browsing = false) => {
    if (!samePlace({rel, view: "preview"}, here.current)) go({rel, view: "preview"}, browsing ? "replace" : "push");
  }, [go]);

  const onPlace = useCallback((next: Place, page: PageInfo) => {
    setInfo(page);
    if (samePlace(next, here.current)) return;
    history.replaceState(null, "", placeHash(next) || location.pathname);
    settle(next);
  }, [settle]);

  useEffect(() => {
    const first = placeFromHash(location.hash) ?? (config.changes ? {rel: "", view: "diff" as const} : here.current);
    if (first.view === "diff") setTab("changes");
    go(first, "replace");
    const back = () => {
      const to = placeFromHash(location.hash) ?? {rel: "", view: "preview" as const};
      if (samePlace(to, here.current)) return;
      settle(to);
      preview.current!.show(to);
    };
    addEventListener("popstate", back);
    return () => removeEventListener("popstate", back);
  }, [go, settle]);

  // Resting the pointer on a file gets it ready, so the click feels instant.
  const hover = useRef({timer: 0, done: new Set<string>()});
  const warm = useCallback((rel: string) => {
    const h = hover.current;
    clearTimeout(h.timer);
    if (h.done.has(rel)) return;
    h.timer = window.setTimeout(() => {
      h.done.add(rel);
      setTimeout(() => h.done.delete(rel), 15_000);
      fetch(`${api}warm?path=${pathParam(rel)}`).catch(() => {});
    }, 45);
  }, []);

  /* Appearance */

  const saving = useRef(0);
  const change = useCallback((part: Partial<Prefs>) => {
    const apply = () => setPrefs(old => {
      const next = {...old, ...part};
      clearTimeout(saving.current);
      saving.current = window.setTimeout(() => savePrefs(next), 150);
      return next;
    });
    if (part.theme && document.startViewTransition && !calm) {
      document.startViewTransition(async () => {
        flushSync(apply);
        await new Promise(r => setTimeout(r, 60)); // the page inside repaints too
      });
    } else apply();
  }, []);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    preview.current!.look({theme: prefs.theme, font: prefs.font, size: prefs.size});
  }, [prefs.theme, prefs.font, prefs.size]);

  const toggleSidebar = useCallback(() => change({closed: !app.current!.classList.contains("closed")}), [change]);
  // The preview takes its new width once, then glides there: one layout, not sixty.
  const wasClosed = useRef(prefs.closed);
  useLayoutEffect(() => {
    if (wasClosed.current === prefs.closed) return;
    wasClosed.current = prefs.closed;
    if (calm) return;
    const from = prefs.closed ? prefs.width : -prefs.width;
    stage.current!.animate([{transform: `translateX(${from}px)`}, {transform: "none"}],
      {duration: 320, easing: "cubic-bezier(.2,.8,.2,1)"});
  }, [prefs.closed, prefs.width]);

  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const handle = e.currentTarget, el = app.current!;
    let width = prefs.width;
    handle.setPointerCapture(e.pointerId);
    el.classList.add("dragging");
    const move = (m: globalThis.PointerEvent) => {
      width = Math.round(Math.min(Math.max(m.clientX, 180), 640, innerWidth * .6));
      el.style.setProperty("--w", width + "px");
    };
    const end = () => {
      handle.removeEventListener("pointermove", move);
      el.classList.remove("dragging");
      change({width});
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", end, {once: true});
  };

  /* Keys */

  const onKey = useCallback((key: string) => {
    if (key === "b") toggleSidebar();
    if (key === "k") { window.focus(); setPalette(true); }
    if (key === "/") {
      if (app.current!.classList.contains("closed")) flushSync(toggleSidebar);
      window.focus();
      find.current!.focus(); // at once, so no typed letter is lost
      find.current!.select();
    }
  }, [toggleSidebar]);

  useEffect(() => {
    const listen = (e: KeyboardEvent) => {
      const combo = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && (e.key === "b" || e.key === "k");
      const typing = (e.target as Element).closest?.("input, dialog");
      if (combo || (e.key === "/" && !typing)) { e.preventDefault(); onKey(e.key); }
    };
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, [onKey]);

  /* Copying */

  const copy = (what: string, text: string | Promise<string>, label: string) => copyText(text).then(() => {
    setCopied(what);
    say(label);
    setTimeout(() => setCopied(c => c === what ? "" : c), 1400);
  }, () => say("Could not copy"));
  const toastTimer = useRef(0);
  const say = (text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 1500);
  };
  const contents = () => fetch(fileUrl(place.rel) + "?raw=1").then(r => {
    if (!r.ok) throw new Error(String(r.status));
    return r.text();
  });

  const {rel, view} = place, letter = letters.get(rel);
  const isFile = !!rel && !rel.endsWith("/") && info.kind !== "dir";
  const textual = ["doc", "code", "sheet", "html"].includes(info.kind) && !/\.(docx|xlsx|xlsm|zip|jar|whl|tar|tgz|gz|bz2|xz|ttf|otf|woff2?|pdf)$/i.test(rel);
  const crumbs = rel.split("/").filter(Boolean);
  const showDiff = (path: string) => go({rel: path, view: "diff"});
  const q = filter.toLowerCase();
  const listed = [...letters].filter(([path]) => path.toLowerCase().includes(q));

  return (
    <div className={"app" + (prefs.closed ? " closed" : "")} ref={app} style={{"--w": prefs.width + "px"} as object}>
      <aside inert={prefs.closed}>
        <header>
          <strong title={config.title}>{config.title}</strong>
          {tab === "files" && open.size > 0 && <Tool icon="collapse" label="Collapse all folders" onClick={() => setOpen(new Set())}/>}
          <Tool icon="sidebar" label={`Hide sidebar (${mod}B)`} onClick={toggleSidebar}/>
        </header>
        {changes && (
          <div className="segments tabs" role="group" aria-label="Sidebar" style={{"--at": tab === "files" ? 0 : 1} as object}>
            <button aria-pressed={tab === "files"} onClick={() => setTab("files")}>Files</button>
            <button aria-pressed={tab === "changes"} onClick={() => { setTab("changes"); if (letters.size && view !== "diff") showDiff(""); }}>
              Changes{letters.size > 0 && <span className="count" key={letters.size}>{letters.size}</span>}
            </button>
          </div>
        )}
        <label className="find">
          <Icon name="search"/>
          <input ref={find} type="search" placeholder="Filter" aria-label="Filter files" autoComplete="off" spellCheck={false}
                 value={filter} onChange={e => setFilter(e.target.value)}
                 onKeyDown={e => { if (e.key === "Escape") { setFilter(""); e.currentTarget.blur(); } }}/>
          <kbd>/</kbd>
        </label>
        {!nodes ? <div className="tree-bones">{[62, 48, 74, 55, 40, 68, 52].map((w, i) => <div key={i} className="bone" style={{width: w + "%"}}/>)}</div>
          : tab === "files" ? (
            <Tree nodes={nodes} open={open} setOpen={setOpen} filter={filter} current={view === "preview" ? rel : ""}
                  changes={letters} onOpen={openFile} onHover={warm}/>
          ) : (
            <div className="changes">
              {!letters.size && <p className="none">Nothing to commit</p>}
              {letters.size > 0 && <button className={"change" + (view === "diff" && !rel ? " on" : "")} onClick={() => showDiff("")}>All changes</button>}
              {listed.map(([path, l], i) => {
                const cut = path.lastIndexOf("/") + 1;
                return (
                  <button key={path} title={path} className={"change" + (view === "diff" && path === rel ? " on" : "")}
                          style={{animationDelay: Math.min(i, 14) * 12 + "ms"}} onClick={() => showDiff(path)}>
                    <FileIcon path={path}/><span className="name">{path.slice(cut)}</span>
                    <small>{path.slice(0, cut)}</small><span className={"git " + l}>{l}</span>
                  </button>
                );
              })}
            </div>
          )}
      </aside>
      <div className="handle" onPointerDown={drag}/>

      <section ref={stage}>
        <header>
          {prefs.closed && <Tool icon="sidebar" label={`Show sidebar (${mod}B)`} onClick={toggleSidebar}/>}
          <div className="crumbs" key={view + rel}>
            {crumbs.length ? crumbs.map((part, i) => <span key={i} className={i === crumbs.length - 1 ? "last" : ""}>{part}</span>)
              : <span className="last">{view === "diff" ? "All changes" : config.title}</span>}
            {isFile && view === "preview" && info.size && <small>{info.size}</small>}
          </div>
          {letter && letter !== "D" && (
            <div className="segments modes" role="group" aria-label="View" style={{"--at": view === "preview" ? 0 : 1} as object}>
              <button aria-pressed={view === "preview"} onClick={() => go({rel, view: "preview"})}>Preview</button>
              <button aria-pressed={view === "diff"} onClick={() => showDiff(rel)}>Diff</button>
            </div>
          )}
          <button className="search" onClick={() => setPalette(true)} title="Open a file">
            <Icon name="search"/><span>Open</span><kbd>{mod}K</kbd>
          </button>
          {isFile && letter !== "D" && <>
            {textual && <Tool icon="copy" label="Copy file contents" done={copied === "contents"}
                              onClick={() => copy("contents", contents(), "Contents copied")}/>}
            <Tool icon="link" label="Copy path" done={copied === "path"} onClick={() => copy("path", rel, "Path copied")}/>
            <Tool icon="reload" label="Reload" onClick={() => preview.current!.show(place)}/>
            <Tool icon="open" label="Open in new tab" onClick={() => window.open(fileUrl(rel), "_blank", "noopener")}/>
            <a className="tool" href={fileUrl(rel) + "?download=1"} title="Download" aria-label="Download"><Icon name="download"/></a>
          </>}
          <Appearance prefs={prefs} onChange={change}/>
        </header>
        <Preview ref={preview} onPlace={onPlace} onOpen={go} onKey={onKey}/>
      </section>

      {palette && <Palette files={files} recent={recent} onPick={openFile} onHover={warm} onClose={() => setPalette(false)}/>}
      <div className={"toast" + (toast ? " show" : "")} role="status">{toast}</div>
    </div>
  );
}
