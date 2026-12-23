import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import type {KeyboardEvent as Press, PointerEvent} from "react";
import {flushSync} from "react-dom";
import {Appearance} from "./Appearance";
import {FileIcon, Icon, isText} from "./icons";
import type {IconName} from "./icons";
import {Help} from "./Help";
import {ago, exactly} from "../shared/ago";
import {alive, api, brief, calm, command, config, copyText, fileUrl, flatten, keep, kept, listFiles, listFolders, parents, pathParam, placeFromHash, placeHash, samePlace, savePrefs, tidy} from "./lib";
import type {Node, Place, Prefs, TreeData} from "./lib";
import {Menu} from "./Menu";
import type {Item, MenuAt} from "./Menu";
import {Palette} from "./Palette";
import {Preview} from "./Preview";
import type {PageInfo, PreviewHandle} from "./Preview";
import {ShareDialog} from "./ShareDialog";
import {busy, nothing, receiver, useSharing} from "./sharing";
import type {Shared} from "./sharing";
import {Toast, useToast} from "./Toast";
import {Tree} from "./Tree";

const mac = /Mac|iP/.test(navigator.platform);
const mod = mac ? "⌘" : "Ctrl ";
const none = new Map<string, string>();
const small = matchMedia("(max-width: 760px)");
const widths = {least: 180, most: 640, usual: 280};
type Tab = "files" | "changes";

/** Asks for the tree again and again, but gets an answer in full only when it changed.
    Less often the longer nothing happens, and at once when something may have.
    gone means that peek has stopped, so what is on the screen no longer changes. */
function useTree() {
  const look = useRef(() => {});
  const [nodes, setNodes] = useState<Node[] | null>(null);
  const [changes, setChanges] = useState<Map<string, string> | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let digest = "", timer = 0, stopped = false, busy = false, still = 0, asked = 0, missed = false;
    const refresh = async () => {
      if (busy || stopped) return;
      busy = true;
      clearTimeout(timer);
      const began = asked = performance.now();
      try {
        const r = await fetch(`${api}tree?path=${pathParam(config.folder || ".")}&known=${digest}`);
        const data: TreeData = await r.json();
        missed = false;
        setGone(false);
        still = data.tree ? 0 : still + 1;
        if (data.tree) {
          digest = data.digest;
          setNodes(data.tree);
          setChanges(data.changes ? new Map(data.changes) : null);
        }
      } catch {
        still += 4;
        await new Promise(r => setTimeout(r, 300)); // a page that is being left loses its requests too
        missed = !await alive();
        if (!stopped) setGone(missed);
      }
      busy = false;
      // Big folders take longer to read, so ask for them less often.
      const pause = Math.min(Math.max(2000, (performance.now() - began) * 25) * Math.min(1 + still / 8, 3), missed ? 3000 : 30_000);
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
  return {nodes, changes, gone, setGone, look: useCallback(() => look.current(), [])};
}

type Copying = "" | "busy" | "done";
function Tool({icon, label, onClick, state}: {icon: IconName; label: string; onClick: () => void; state?: Copying}) {
  const done = state === "done" || (state === undefined ? undefined : false), says = done ? "Copied" : label;
  return (
    <button className={"tool " + (state ?? "")} title={says} aria-label={says} onClick={onClick}>
      <Icon name={icon}/>{done !== undefined && <Icon name="check" className="tick"/>}
    </button>
  );
}

export function App() {
  const {nodes, changes, gone, setGone, look} = useTree();
  const [prefs, setPrefs] = useState<Prefs>(config.prefs);
  const [place, setPlace] = useState<Place>({rel: config.start, view: "preview"});
  const [info, setInfo] = useState<PageInfo & {of: string}>({kind: "", size: "", edited: 0, of: ""});
  const [open, setOpen] = useState(() => new Set(kept<string[]>("open", [])));
  const [filter, setFilter] = useState(() => kept("filter", ""));
  const [tab, setTab] = useState<Tab>(() => kept<Tab>("tab", "files"));
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [sharing, setSharing] = useState<string | null>(null);
  const shared = useSharing(sharing !== null);
  const share = gone ? nothing : shared.state;
  // On a narrow window the sidebar is a drawer that covers the preview.
  const [narrow, setNarrow] = useState(small.matches);
  const [drawer, setDrawer] = useState(false);
  const closed = narrow ? !drawer : prefs.closed;
  const [recent, setRecent] = useState(() => kept<string[]>("recent", []));
  const [copying, setCopying] = useState<Copying>("");
  const toast = useToast(), {say} = toast;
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
  useEffect(() => keep("open", [...open].slice(0, 5000)), [open]);
  useEffect(() => keep("filter", filter), [filter]);
  useEffect(() => keep("tab", tab), [tab]);
  useEffect(() => keep("recent", recent), [recent]);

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

  const onLost = useCallback(() => { setGone(true); look(); }, [setGone, look]);
  const onPlace = useCallback((next: Place, page: PageInfo) => {
    setInfo({...page, of: next.rel});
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
      saving.current = window.setTimeout(() => savePrefs(next).catch(() =>
        say("Couldn’t save your settings. They stay for now, but not for next time.")), 150);
      return next;
    });
    if (part.theme && document.startViewTransition && !calm()) {
      document.startViewTransition(async () => {
        flushSync(apply);
        await new Promise(r => setTimeout(r, 60)); // the page inside repaints too
      });
    } else apply();
  }, [say]);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = prefs.theme;
    preview.current!.look({theme: prefs.theme, font: prefs.font, size: prefs.size, wide: prefs.wide});
  }, [prefs.theme, prefs.font, prefs.size, prefs.wide]);

  const toggleSidebar = useCallback(() => {
    if (small.matches) setDrawer(d => !d);
    else change({closed: !app.current!.classList.contains("closed")});
  }, [change]);
  // The preview takes its new width once, then glides there: one layout, not sixty.
  const wasClosed = useRef(prefs.closed), gliding = useRef<Animation>(undefined);
  useLayoutEffect(() => {
    if (wasClosed.current === prefs.closed) return;
    wasClosed.current = prefs.closed;
    if (calm() || small.matches) return;
    // Pressed again halfway, it turns around from where it is.
    const at = gliding.current?.playState === "running" ? new DOMMatrix(getComputedStyle(stage.current!).transform).m41 : 0;
    gliding.current?.cancel();
    const from = at + (prefs.closed ? prefs.width : -prefs.width);
    gliding.current = stage.current!.animate([{transform: `translateX(${from}px)`}, {transform: "none"}],
      {duration: prefs.closed ? 160 : 220, easing: "cubic-bezier(.2,.8,.2,1)"});
  }, [prefs.closed, prefs.width]);

  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const handle = e.currentTarget, el = app.current!;
    let width = prefs.width;
    handle.setPointerCapture(e.pointerId);
    el.classList.add("dragging");
    const move = (m: globalThis.PointerEvent) => {
      width = Math.round(Math.min(Math.max(m.clientX, widths.least), widths.most, innerWidth * .6));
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

  const nudge = (e: Press) => {
    const by = {ArrowLeft: -20, ArrowRight: 20}[e.key];
    if (!by && e.key !== "Enter") return;
    e.preventDefault();
    change({width: by ? Math.min(Math.max(prefs.width + by, widths.least), widths.most) : widths.usual});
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
      if (e.key === "Escape" && small.matches && !document.querySelector("dialog[open], .menu, .popover.open")) setDrawer(false);
      const typing = (e.target as Element).closest?.("input, dialog, .menu") || e.metaKey || e.ctrlKey || e.altKey;
      if ((combo && !document.querySelector("dialog[open]")) || (["/", "?", "s"].includes(e.key) && !typing)) { e.preventDefault(); onKey(e.key); }
    };
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, [onKey]);

  const closeMenu = useCallback(() => setMenu(null), []);

  /* Copying */

  /** Rejects when it did not work, after saying why. */
  const copy = async (name: string, text: string | Promise<string>) => {
    try { await copyText(text); } catch (e) {
      const why = await Promise.resolve(text).then(() => "Your browser didn’t allow it. Click the page once, then try again.", e => e.message);
      say(`Couldn’t copy ${name}. ${why}`);
      throw e;
    }
  };
  const contents = async (rel: string) => {
    const r = await fetch(fileUrl(rel) + "?raw=1").catch(() => { throw new Error("peek has stopped."); });
    if (!r.ok) throw new Error("It isn’t there any more.");
    return r.text();
  };
  const copyOpen = () => {
    setCopying("busy");
    copy(brief(title!), contents(rel)).then(() => {
      setCopying("done");
      setTimeout(() => setCopying(c => c === "done" ? "" : c), 1400);
    }, () => setCopying(""));
  };

  /* Sharing */

  const stopSharing = ({id, name}: Shared) => {
    say(`Stopped sharing ${brief(name)}`, () => shared.resume(id).then(() => say(`Sharing ${brief(name)} again, at the same link`),
      e => say(`Couldn’t share ${brief(name)} again. ${e.message}`)));
    shared.stop(id).catch(e => say(`Couldn’t stop sharing ${brief(name)}, so its link still works. ${e.message}`));
  };
  // The dialog shows how downloads go. When it is closed, a message says how they went.
  const told = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    if (share === nothing) return;
    const before = told.current;
    told.current = new Map(share.transfers.map(t => [t.id, t.status]));
    if (!before || sharing !== null) return;
    const news = share.transfers.filter(t => t.status !== before.get(t.id) && (t.status === "done" || t.status === "failed"));
    if (!news.length) return;
    const {title, device, status} = news[0], more = news.length > 1 ? `, and ${news.length - 1} more` : "";
    say(status === "done" ? `${brief(title || "Your files")} is on ${receiver(device)} now${more}`
      : `${brief(title || "Your files")} didn’t get to ${receiver(device)}. The link still works, so it can be tried again.`);
  }, [share, sharing, say]);

  const {rel, view} = place, letter = letters.get(rel);
  const isFile = !!rel && !rel.endsWith("/") && info.kind !== "dir";
  const textual = ["doc", "code", "sheet", "html"].includes(info.kind) && isText(rel);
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
        ...(isText(path)
          ? [{icon: "copy", label: "Copy contents", done: "Copied", run: () => copy(brief(clean.split("/").pop()!), contents(path))} as Item] : []),
      ]),
      {icon: "link", label: "Copy path", done: "Copied", run: () => copy("the path", clean || ".")},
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
    // There is no button left to say so, as the list has closed.
    ...(isFile && letters.get(rel) !== "D" ? items(rel, false).filter(i => i && i.icon !== "share").map(i => i!.done ? {...i!,
      run: () => Promise.resolve(i!.run()).then(() => say(i!.icon === "copy" ? `Copied what is in ${brief(title!)}` : `Copied the path of ${brief(title!)}`), () => {})} : i!) : []),
    {icon: "expand", label: "Expand all folders", run: () => deep("", true)},
    {icon: "collapse", label: "Collapse all folders", run: () => setOpen(new Set())},
    {icon: "sun", label: "Light theme", run: () => change({theme: "light"})},
    {icon: "moon", label: "Dark theme", run: () => change({theme: "dark"})},
    {icon: "auto", label: "System theme", run: () => change({theme: "system"})},
    {icon: "sidebar", label: "Toggle sidebar", keys: mod + "B", run: toggleSidebar},
    {icon: "keyboard", label: "Keyboard shortcuts", keys: "?", run: () => setHelp(true)},
  ];
  const showDiff = (path: string) => go({rel: path, view: "diff"});
  const q = tidy(filter);
  const listed = [...letters].filter(([path]) => path.toLowerCase().includes(q));

  /** The first file that the filter leaves. */
  const first = () => tab === "files" ? flatten(nodes ?? [], open, filter).find(r => !r.folder && !r.link)?.path : listed[0]?.[0];
  const openMenu = (from: Element, items: (Item | null)[]) => {
    const r = from.getBoundingClientRect();
    setMenu(old => old ? null : {x: r.right - 230, y: r.bottom + 6, items, from});
  };
  const [, tick] = useState(0); // "2 minutes ago" moves on
  useEffect(() => { const timer = setInterval(() => { if (!document.hidden) tick(n => n + 1); }, 20_000); return () => clearInterval(timer); }, []);
  const [toldCommand, setToldCommand] = useState(false);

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
          <input ref={find} type="search" placeholder="Filter" aria-label="Filter files" title="Filter by name or path (/)" autoComplete="off" spellCheck={false}
                 value={filter} onChange={e => setFilter(e.target.value)}
                 onKeyDown={e => {
                   if (e.key === "Escape") { setFilter(""); e.currentTarget.blur(); }
                   if (e.key === "Enter" && q && first()) tab === "files" ? openFile(first()!) : showDiff(first()!);
                   if (e.key === "ArrowDown") { e.preventDefault(); app.current!.querySelector<HTMLElement>(".tree, .changes button")?.focus(); }
                 }}/>
          <kbd>/</kbd>
        </label>
        {!nodes ? <div className="tree-bones">{[62, 48, 74, 55, 40, 68, 52].map((w, i) => <div key={i} className="bone" style={{width: w + "%"}}/>)}</div>
          : tab === "files" ? (
            <Tree nodes={nodes} open={open} setOpen={setOpen} filter={filter} current={view === "preview" ? rel : ""}
                  changes={letters} onOpen={openFile} onHover={warm} onShare={setSharing} onDeep={deep} onClear={() => { setFilter(""); find.current!.focus(); }}
                  onMenu={(path, folder, x, y) => setMenu({x, y, items: items(path, folder)})}/>
          ) : (
            <div className="changes" onKeyDown={e => {
              const by = {ArrowDown: 1, ArrowUp: -1}[e.key], all = [...e.currentTarget.querySelectorAll("button")];
              if (by) { e.preventDefault(); all[all.indexOf(document.activeElement as HTMLButtonElement) + by]?.focus(); }
            }}>
              {!letters.size && <p className="none">No changes since your last commit. Edits show up here as you save them.</p>}
              {letters.size > 0 && !listed.length && <div className="none"><p>No changed file is called “{filter.trim()}”.</p>
                <button className="text" onClick={() => setFilter("")}>Show all changes</button></div>}
              {letters.size > 0 && <button className={"change" + (view === "diff" && !rel ? " on" : "")} onClick={() => showDiff("")}>All changes</button>}
              {listed.map(([path, l]) => {
                const cut = path.lastIndexOf("/") + 1;
                return (
                  <button key={path} title={path} className={"change" + (view === "diff" && path === rel ? " on" : "")}
                          onClick={() => showDiff(path)}>
                    <FileIcon path={path}/><span className="name">{path.slice(cut)}</span>
                    <small>{path.slice(0, cut)}</small><span className={"git " + l}>{l}</span>
                  </button>
                );
              })}
            </div>
          )}
      </aside>
      <div className="handle" onPointerDown={drag} onDoubleClick={() => change({width: widths.usual})} onKeyDown={nudge}
           role="separator" tabIndex={0} aria-label="Width of the sidebar" aria-orientation="vertical" aria-valuenow={prefs.width}
           aria-valuemin={widths.least} aria-valuemax={widths.most} title="Drag or press ← → to resize, double-click to reset"/>

      <section ref={stage}>
        <header>
          {closed && <Tool icon="sidebar" label={`Show sidebar (${mod}B)`} onClick={toggleSidebar}/>}
          <div className="crumbs">
            {crumbs.length === base ? <span className="last">{view === "diff" ? "All changes" : config.title}</span>
              : <button onClick={() => openFile(config.folder)}>{config.title}</button>}
            {crumbs.slice(base).map((part, i, list) => i === list.length - 1 ? <span key={i} className="last">{part}</span>
              : <button key={i} onClick={() => openFile(crumbs.slice(0, base + i + 1).join("/") + "/")}>{part}</button>)}
            {isFile && view === "preview" && info.size && info.of === rel && (
              <small title={info.edited ? "Edited " + exactly(info.edited) : ""}>{info.size}{info.edited > 0 && <span>, edited {ago(info.edited)}</span>}</small>)}
          </div>
          {letter && letter !== "D" && (
            <div className="segments modes" role="group" aria-label="View" style={{"--at": view === "preview" ? 0 : 1} as object}>
              <button aria-pressed={view === "preview"} onClick={() => go({rel, view: "preview"})}>Preview</button>
              <button aria-pressed={view === "diff"} onClick={() => showDiff(rel)}>Diff</button>
            </div>
          )}
          <button className="search" onClick={() => setPalette(true)} title={`Open a file or run a command (${mod}K)`}>
            <Icon name="search"/><span>Open</span><kbd>{mod}K</kbd>
          </button>
          {isFile && letter !== "D" && <>
            {textual && !narrow && <Tool icon="copy" label="Copy file contents" state={copying} onClick={copyOpen}/>}
            <button className="tool" title="More" aria-label="More" aria-haspopup="menu" aria-expanded={!!menu?.from}
                    onClick={e => openMenu(e.currentTarget, items(rel, false).slice(1))}><Icon name="more" className="dots"/></button>
          </>}
          <Appearance prefs={prefs} onChange={change}/>
          {!(letter === "D" && rel) && (
            <button className="share-button" onClick={() => onKey("s")}
                    title={"Share (S)" + (share.shares.length ? `\nSharing now: ${share.shares.map(s => s.name).join(", ")}` : "")}>
              <Icon name="share"/><span>Share</span>
              {share.shares.length > 0 && <i className={"live-dot" + (share.transfers.some(busy) ? " moving" : "")} role="img" aria-label="Sharing now"/>}
            </button>)}
        </header>
        {gone && (
          <div className="gone" role="alert">
            <p><b>peek has stopped</b>, so this page isn’t updating. To carry on, run this in your terminal:</p>
            <code title={command}>{command}</code>
            <button className="text" onClick={() => copy("the command", command).then(() => { setToldCommand(true); setTimeout(() => setToldCommand(false), 1400); }, () => {})}>
              {toldCommand ? "Copied" : "Copy"}</button>
          </div>)}
        <Preview ref={preview} gone={gone} onLost={onLost} onPlace={onPlace} onOpen={go} onKey={onKey} onChanged={look}/>
      </section>

      {palette && <Palette commands={commands} files={files} recent={recent} onPick={openFile} onHover={warm} onClose={() => setPalette(false)}/>}
      {sharing !== null && <ShareDialog path={sharing} sharing={shared} onStop={stopSharing} onClose={() => setSharing(null)}/>}
      {help && <Help mod={mod} onClose={() => setHelp(false)}/>}
      {menu && <Menu menu={menu} onClose={closeMenu}/>}
      <Toast toast={toast} mod={mod}/>
    </div>
  );
}
