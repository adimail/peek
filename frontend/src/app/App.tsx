import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import type {PointerEvent} from "react";
import {flushSync} from "react-dom";
import {Appearance} from "./Appearance";
import {FileIcon, Icon} from "./icons";
import type {IconName} from "./icons";
import {Help} from "./Help";
import {api, calm, config, copyText, fileUrl, listFiles, listFolders, parents, pathParam, placeFromHash, placeHash, samePlace, savePrefs} from "./lib";
import type {Node, Place, Prefs, TreeData} from "./lib";
import {Menu} from "./Menu";
import type {Item, MenuAt} from "./Menu";
import {Palette} from "./Palette";
import {Preview} from "./Preview";
import type {PageInfo, PreviewHandle} from "./Preview";
import {ShareDialog} from "./ShareDialog";
import {busy, useSharing} from "./sharing";
import {Tree} from "./Tree";

const mac = /Mac|iP/.test(navigator.platform);
const mod = mac ? "⌘" : "Ctrl ";
const none = new Map<string, string>();
const small = matchMedia("(max-width: 760px)");
const remembered = (): Set<string> => {
  try { return new Set(JSON.parse(sessionStorage.getItem("open:" + config.base) ?? "[]")); } catch { return new Set(); }
};

const notText = /\.(docx|xlsx|xlsm|zip|jar|whl|tar|tgz|gz|bz2|xz|ttf|otf|woff2?|pdf|ico|exe|bin|dmg|so|dylib|dll|pyc)$/i;
const media = /\.(png|jpe?g|gif|webp|avif|bmp|mp4|webm|mov|m4v|ogv|mkv|avi|mp3|wav|ogg|m4a|flac|aac|opus|stl|glb|3mf)$/i;

/** Asks for the tree again and again, but gets an answer in full only when it changed.
    Less often the longer nothing happens, and at once when something may have. */
function useTree() {
  const look = useRef(() => {});
  const [nodes, setNodes] = useState<Node[] | null>(null);
  const [changes, setChanges] = useState<Map<string, string> | null>(null);
  useEffect(() => {
    let digest = "", timer = 0, stopped = false, busy = false, still = 0, asked = 0;
    const refresh = async () => {
      if (busy || stopped) return;
      busy = true;
      clearTimeout(timer);
      const began = asked = performance.now();
      try {
        const r = await fetch(`${api}tree?path=${pathParam(config.folder || ".")}&known=${digest}`);
        const data: TreeData = await r.json();
        still = data.tree ? 0 : still + 1;
        if (data.tree) {
          digest = data.digest;
          setNodes(data.tree);
          setChanges(data.changes ? new Map(data.changes) : null);
        }
      } catch { still += 4; }
      busy = false;
      // Big folders take longer to read, so ask for them less often.
      const pause = Math.min(Math.max(2000, (performance.now() - began) * 25) * Math.min(1 + still / 8, 3), 30_000);
      if (!document.hidden && !stopped) timer = window.setTimeout(refresh, pause);
    };
    look.current = () => {
      if (document.hidden) return;
      still = 0;
      clearTimeout(timer);
      timer = window.setTimeout(refresh, Math.max(120, asked + 1500 - performance.now()));
    };
    const back = () => look.current();
    document.addEventListener("visibilitychange", back);
    addEventListener("focus", back);
    refresh();
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", back); removeEventListener("focus", back); };
  }, []);
  return {nodes, changes, look: useCallback(() => look.current(), [])};
}

function Tool({icon, label, onClick, done}: {icon: IconName; label: string; onClick: () => void; done?: boolean}) {
  return (
    <button className={"tool" + (done ? " done" : "")} title={label} aria-label={label} onClick={onClick}>
      <Icon name={icon}/>{done !== undefined && <Icon name="check" className="tick"/>}
    </button>
  );
}

export function App() {
  const {nodes, changes, look} = useTree();
  const [prefs, setPrefs] = useState<Prefs>(config.prefs);
  const [place, setPlace] = useState<Place>({rel: config.start, view: "preview"});
  const [info, setInfo] = useState<PageInfo>({kind: "", size: ""});
  const [open, setOpen] = useState(remembered);
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<"files" | "changes">("files");
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const {state: share, act} = useSharing(sharing !== null);
  // On a narrow window the sidebar is a drawer that covers the preview.
  const [narrow, setNarrow] = useState(small.matches);
  const [drawer, setDrawer] = useState(false);
  const closed = narrow ? !drawer : prefs.closed;
  const [recent, setRecent] = useState<string[]>([]);
  const [copied, setCopied] = useState("");
  const [toast, setToast] = useState("");
  const preview = useRef<PreviewHandle>(null);
  const find = useRef<HTMLInputElement>(null), app = useRef<HTMLDivElement>(null), stage = useRef<HTMLElement>(null);
  const files = useMemo(() => nodes ? listFiles(nodes) : [], [nodes]);
  const folders = useMemo(() => nodes ? listFolders(nodes) : [], [nodes]);
  const allOpen = useMemo(() => folders.every(f => open.has(f)), [folders, open]);
  const letters = changes ?? none;
  const here = useRef(place);
  here.current = place;

  useEffect(() => {
    const change = () => setNarrow(small.matches);
    small.addEventListener("change", change);
    return () => small.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    try { sessionStorage.setItem("open:" + config.base, JSON.stringify([...open].slice(0, 5000))); } catch {}
  }, [open]);

  /* Folders */

  const deep = useCallback((path: string, on: boolean) => setOpen(old => {
    const inside = folders.filter(f => !path || f === path || f.startsWith(path + "/"));
    const next = new Set(old);
    for (const f of inside) if (on) next.add(f); else next.delete(f);
    return next;
  }), [folders]);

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
    setDrawer(false);
    preview.current!.show(next, {scroll});
  }, [settle]);

  const openFile = useCallback((rel: string, browsing = false) => {
    if (!samePlace({rel, view: "preview"}, here.current)) go({rel, view: "preview"}, browsing ? "replace" : "push");
  }, [go]);

  const onPlace = useCallback((next: Place, page: PageInfo) => {
    setInfo(page);
    if (page.kind === "dir" && next.rel) next = {...next, rel: next.rel.replace(/\/?$/, "/")};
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
    preview.current!.look({theme: prefs.theme, font: prefs.font, size: prefs.size, wide: prefs.wide});
  }, [prefs.theme, prefs.font, prefs.size, prefs.wide]);

  const toggleSidebar = useCallback(() => {
    if (small.matches) setDrawer(d => !d);
    else change({closed: !app.current!.classList.contains("closed")});
  }, [change]);
  // The preview takes its new width once, then glides there: one layout, not sixty.
  const wasClosed = useRef(prefs.closed);
  useLayoutEffect(() => {
    if (wasClosed.current === prefs.closed) return;
    wasClosed.current = prefs.closed;
    if (calm || small.matches) return;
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
    if (key === "?") { window.focus(); setHelp(true); }
    if (key === "s") { window.focus(); setSharing(here.current.rel.replace(/\/$/, "")); }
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
      const typing = (e.target as Element).closest?.("input, dialog, .menu") || e.metaKey || e.ctrlKey || e.altKey;
      if ((combo && !document.querySelector("dialog[open]")) || (["/", "?", "s"].includes(e.key) && !typing)) { e.preventDefault(); onKey(e.key); }
    };
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, [onKey]);

  const closeMenu = useCallback(() => setMenu(null), []);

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
  const contents = (rel: string) => fetch(fileUrl(rel) + "?raw=1").then(r => {
    if (!r.ok) throw new Error(String(r.status));
    return r.text();
  });

  const {rel, view} = place, letter = letters.get(rel);
  const isFile = !!rel && !rel.endsWith("/") && info.kind !== "dir";
  const textual = ["doc", "code", "sheet", "html"].includes(info.kind) && !notText.test(rel);
  const crumbs = rel.split("/").filter(Boolean), base = config.folder.split("/").filter(Boolean).length;
  const title = crumbs.at(-1);
  useEffect(() => { document.title = title ? `${title} · ${config.title}` : `${config.title} · peek`; }, [title]);

  /* Menus and commands */

  const items = (path: string, folder: boolean): (Item | null)[] => {
    const clean = path.replace(/\/$/, ""), isFolder = folder || path.endsWith("/");
    return [
      {icon: "share", label: "Share", keys: path === rel ? "S" : undefined, run: () => setSharing(clean)},
      ...(isFolder ? [
        {icon: "folder", label: "Open folder page", run: () => openFile(clean ? clean + "/" : "")} as Item,
        ...(folder ? [{icon: "expand", label: "Expand everything inside", run: () => deep(clean, true)} as Item,
          {icon: "collapse", label: "Collapse everything inside", run: () => deep(clean, false)} as Item] : []),
      ] : [
        ...(!notText.test(path) && !media.test(path)
          ? [{icon: "copy", label: "Copy contents", run: () => copy("contents", contents(path), "Contents copied")} as Item] : []),
      ]),
      {icon: "link", label: "Copy path", run: () => copy("path", clean || ".", "Path copied")},
      null,
      ...(path === rel ? [{icon: "reload", label: "Reload", run: () => preview.current!.show(place)} as Item] : []),
      ...(isFolder ? [] : [
        {icon: "open", label: "Open in new tab", run: () => window.open(fileUrl(path), "_blank", "noopener")} as Item,
        {icon: "download", label: "Download", run: () => location.assign(fileUrl(path) + "?download=1")} as Item]),
    ].filter((item, i, list) => item || (i > 0 && i < list.length - 1)) as (Item | null)[];
  };
  const commands: Item[] = [
    {icon: "share", label: "Share this " + (isFile ? "file" : "folder"), keys: "S", run: () => onKey("s")},
    ...(rel ? [{icon: "share", label: "Share the whole folder", run: () => setSharing(config.folder.replace(/\/$/, ""))} as Item] : []),
    {icon: "expand", label: "Expand all folders", run: () => deep("", true)},
    {icon: "collapse", label: "Collapse all folders", run: () => setOpen(new Set())},
    {icon: "sun", label: "Light theme", run: () => change({theme: "light"})},
    {icon: "moon", label: "Dark theme", run: () => change({theme: "dark"})},
    {icon: "auto", label: "System theme", run: () => change({theme: "system"})},
    {icon: "sidebar", label: "Toggle sidebar", keys: mod + "B", run: toggleSidebar},
    {icon: "keyboard", label: "Keyboard shortcuts", keys: "?", run: () => setHelp(true)},
  ];
  const showDiff = (path: string) => go({rel: path, view: "diff"});
  const q = filter.toLowerCase();
  const listed = [...letters].filter(([path]) => path.toLowerCase().includes(q));

  return (
    <div className={"app" + (closed ? " closed" : "") + (narrow ? " narrow" : "")} ref={app} style={{"--w": prefs.width + "px"} as object}>
      {narrow && <div className="scrim" onClick={() => setDrawer(false)}/>}
      <aside inert={closed} onPointerEnter={look}>
        <header>
          <strong title={config.title}>{config.title}</strong>
          {tab === "files" && folders.length > 0 && (
            <Tool icon={allOpen ? "collapse" : "expand"} label={allOpen ? "Collapse all folders" : "Expand all folders"}
                  onClick={() => allOpen ? setOpen(new Set()) : deep("", true)}/>)}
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
                  changes={letters} onOpen={openFile} onHover={warm} onShare={setSharing} onDeep={deep}
                  onMenu={(path, folder, x, y) => setMenu({x, y, items: items(path, folder)})}/>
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
      <div className="handle" onPointerDown={drag} onDoubleClick={() => change({width: 280})} title="Drag to resize"/>

      <section ref={stage}>
        <header>
          {closed && <Tool icon="sidebar" label={`Show sidebar (${mod}B)`} onClick={toggleSidebar}/>}
          <div className="crumbs" key={view + rel}>
            {crumbs.length === base ? <span className="last">{view === "diff" ? "All changes" : config.title}</span>
              : <button onClick={() => openFile(config.folder)}>{config.title}</button>}
            {crumbs.slice(base).map((part, i, list) => i === list.length - 1 ? <span key={i} className="last">{part}</span>
              : <button key={i} onClick={() => openFile(crumbs.slice(0, base + i + 1).join("/") + "/")}>{part}</button>)}
            {isFile && view === "preview" && info.size && <small>{info.size}</small>}
          </div>
          {letter && letter !== "D" && (
            <div className="segments modes" role="group" aria-label="View" style={{"--at": view === "preview" ? 0 : 1} as object}>
              <button aria-pressed={view === "preview"} onClick={() => go({rel, view: "preview"})}>Preview</button>
              <button aria-pressed={view === "diff"} onClick={() => showDiff(rel)}>Diff</button>
            </div>
          )}
          <button className="search" onClick={() => setPalette(true)} title="Open a file or run a command">
            <Icon name="search"/><span>Open</span><kbd>{mod}K</kbd>
          </button>
          {isFile && letter !== "D" && <>
            {textual && !narrow && <Tool icon="copy" label="Copy file contents" done={copied === "contents"}
                              onClick={() => copy("contents", contents(rel), "Contents copied")}/>}
            <button className="tool" title="More" aria-label="More" aria-haspopup="menu" onClick={e => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({x: r.right - 230, y: r.bottom + 6, items: items(rel, false).slice(1)});
            }}><Icon name="more" className="dots"/></button>
          </>}
          <Appearance prefs={prefs} onChange={change}/>
          {!(letter === "D" && rel) && (
            <button className="share-button" onClick={() => onKey("s")}
                    title={"Share (S)" + (share.shares.length ? `\nSharing now: ${share.shares.map(s => s.name).join(", ")}` : "")}>
              <Icon name="share"/><span>Share</span>
              {share.shares.length > 0 && <i className={"live-dot" + (share.transfers.some(busy) ? " moving" : "")} role="img" aria-label="Sharing now"/>}
            </button>)}
        </header>
        <Preview ref={preview} onPlace={onPlace} onOpen={go} onKey={onKey} onChanged={look}/>
      </section>

      {palette && <Palette commands={commands} files={files} recent={recent} onPick={openFile} onHover={warm} onClose={() => setPalette(false)}/>}
      {sharing !== null && <ShareDialog path={sharing} state={share} act={act} onClose={() => setSharing(null)}/>}
      {help && <Help mod={mod} onClose={() => setHelp(false)}/>}
      {menu && <Menu menu={menu} onClose={closeMenu}/>}
      <div className={"toast" + (toast ? " show" : "")} role="status">{toast}</div>
    </div>
  );
}
