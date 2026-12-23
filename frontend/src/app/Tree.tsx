// A windowed file tree: only the rows on screen exist, so size does not matter.
// Rows are placed with transforms, which lets the browser slide them for free.
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import type {KeyboardEvent} from "react";
import {FileIcon, Icon} from "./icons";
import {flatten, keep, kept, parents, tidy} from "./lib";
import type {Node, Row} from "./lib";

const H = 30, SPARE = 8;

interface Props {
  nodes: Node[];
  open: Set<string>;
  setOpen: (change: (open: Set<string>) => Set<string>) => void;
  filter: string;
  current: string;
  changes: Map<string, string>;
  onOpen: (path: string, browsing?: boolean) => void;
  onHover: (path: string) => void;
  onShare: (path: string) => void;
  onMenu: (path: string, folder: boolean, x: number, y: number) => void;
  onDeep: (path: string, open: boolean) => void; // a folder and everything in it
  onClear: () => void; // show all files again
}

function Match({text, query}: {text: string; query: string}) {
  const at = text.toLowerCase().indexOf(query);
  return at < 0 ? <>{text}</> : <>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>;
}

export function Tree({nodes, open, setOpen, filter, current: place, changes, onOpen, onHover, onShare, onMenu, onDeep, onClear}: Props) {
  const query = tidy(filter);
  const rows = useMemo(() => flatten(nodes, open, filter), [nodes, open, filter]);
  const index = useMemo(() => new Map(rows.map((row, i) => [row.path, i])), [rows]);
  const current = index.has(place) ? place : place.replace(/\/$/, "");
  const dirty = useMemo(() => new Set([...changes.keys()].flatMap(parents)), [changes]);
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({top: 0, height: 800});
  const [cursor, setCursor] = useState("");
  const [moving, setMoving] = useState(false); // rows glide only right after a folder toggles
  const before = useRef(new Set<string>());
  const browse = useRef(0);

  // Back to where it was, after a reload or a look at the other tab.
  const saved = useRef(kept("tree", {at: "", top: 0})), last = useRef(0), revealed = useRef(saved.current.at);
  useEffect(() => {
    const save = () => keep("tree", {at: revealed.current, top: last.current});
    addEventListener("pagehide", save);
    return () => { removeEventListener("pagehide", save); save(); };
  }, []);

  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setView({top: el.scrollTop, height: el.clientHeight});
    if (saved.current.at === current) el.scrollTop = last.current = saved.current.top;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, []);

  const reveal = useCallback((i: number) => {
    const el = box.current!;
    if (i * H < el.scrollTop) el.scrollTop = i * H - H;
    else if ((i + 2) * H > el.scrollTop + el.clientHeight) el.scrollTop = (i + 2) * H - el.clientHeight;
  }, []);

  // When the open file changes, scroll it into view once its folders are open.
  useEffect(() => {
    const i = index.get(current);
    if (i !== undefined && revealed.current === current) setCursor(old => old || current);
    if (revealed.current !== current && i !== undefined) {
      revealed.current = current;
      setCursor(current);
      reveal(i);
    }
  }, [current, index, reveal]);

  const timer = useRef(0);
  const glide = () => {
    before.current = new Set(rows.map(r => r.path));
    setMoving(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMoving(false), 200);
  };
  const toggle = (path: string, to?: boolean) => {
    glide();
    setOpen(old => {
      const next = new Set(old);
      if (to ?? !old.has(path)) next.add(path); else next.delete(path);
      return next;
    });
  };

  const activate = (row: Row, deep = false) => {
    setCursor(row.path);
    if (row.folder && deep) { glide(); onDeep(row.path, !row.open); }
    else if (row.folder) { if (!query) toggle(row.path); }
    else onOpen(row.path);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.shiftKey && e.key !== "*" && e.key !== "F10") return;
    const i = index.get(cursor) ?? -1, row = rows[i];
    const go = (to: number) => {
      const next = rows[Math.min(Math.max(to, 0), rows.length - 1)];
      if (!next) return;
      setCursor(next.path);
      reveal(index.get(next.path)!);
      clearTimeout(browse.current);
      // Moving through files previews them, once the keys pause for a moment.
      if (!next.folder && !next.link) browse.current = window.setTimeout(() => onOpen(next.path, true), 110);
    };
    const actions: Record<string, () => void> = {
      ArrowDown: () => go(i + 1), ArrowUp: () => go(i - 1), Home: () => go(0), End: () => go(rows.length - 1),
      Enter: () => row && activate(row), " ": () => row && activate(row),
      ArrowRight: () => row?.folder && (row.open ? go(i + 1) : toggle(row.path, true)),
      "*": () => { if (row?.folder) { glide(); onDeep(row.path, true); } },
      ContextMenu: () => {
        const el = box.current!.querySelector(".row.cursor")?.getBoundingClientRect();
        if (row && el) onMenu(row.path, row.folder, el.left + 40, el.bottom);
      },
      F10: () => { if (e.shiftKey) actions.ContextMenu(); },
      ArrowLeft: () => {
        if (row?.folder && row.open && !query) return toggle(row.path, false);
        const parent = row && index.get(parents(row.path).at(-1) ?? "");
        if (parent !== undefined) go(parent);
      },
    };
    if (actions[e.key] && (e.key !== "F10" || e.shiftKey)) { e.preventDefault(); actions[e.key](); }
  };

  // A shorter list scrolls itself back, but only after it was drawn once.
  const top = Math.min(view.top, Math.max(0, rows.length * H - view.height));
  const first = Math.max(0, Math.floor(top / H) - SPARE);
  const end = Math.min(rows.length, Math.ceil((top + view.height) / H) + SPARE);
  const active = index.get(current);
  const part = query.replace(/\/$/, "").split("/").pop()!;

  return (
    <div className={"tree" + (moving ? " moving" : "")} ref={box} role="tree" aria-label="Files" tabIndex={0}
         aria-activedescendant={index.has(cursor) ? "row-" + index.get(cursor) : undefined} onKeyDown={onKeyDown}
         onScroll={e => { const {scrollTop: top, clientHeight: height} = e.currentTarget; last.current = top; setView({top, height}); }}>
      <div className="rows" style={{height: rows.length * H}}>
        {active !== undefined && <div className="marker" style={{transform: `translateY(${active * H}px)`}}/>}
        {rows.slice(first, end).map((row, at) => {
          const i = first + at, letter = changes.get(row.path);
          const isNew = moving && !before.current.has(row.path);
          return (
            <div key={row.path} id={"row-" + i} role="treeitem" aria-level={row.depth + 1} title={row.name}
                 aria-expanded={row.folder ? row.open : undefined} aria-selected={row.path === current}
                 className={"row" + (row.path === cursor ? " cursor" : "") + (row.path === current ? " on" : "")}
                 style={{transform: `translateY(${i * H}px)`}}
                 onClick={e => activate(row, e.altKey)}
                 onContextMenu={e => { e.preventDefault(); setCursor(row.path); onMenu(row.path, row.folder, e.clientX, e.clientY); }} onPointerEnter={() => { if (!row.folder && !row.link) onHover(row.path); }}>
              <div className={"cell" + (isNew ? " fresh" : "")}
                   style={{paddingLeft: 8 + row.depth * 15}}>
                {row.depth > 0 && <span className="guides" style={{width: row.depth * 15}}/>}
                {row.folder ? <Icon name="chevron" className={"chevron" + (row.open ? " open" : "")}/> : <FileIcon path={row.path}/>}
                <span className="name">{part ? <Match text={row.name} query={part}/> : row.name}</span>
                <button className="quick" tabIndex={-1} title={`Share ${row.name}`} aria-label={`Share ${row.name}`}
                        onClick={e => { e.stopPropagation(); onShare(row.path); }}><Icon name="share"/></button>
                {letter ? <span className={"git " + letter}>{letter}</span>
                  : row.folder && dirty.has(row.path) && <span className="dot"/>}
              </div>
            </div>
          );
        })}
      </div>
      {!rows.length && (query ? (
        <div className="none"><p>Nothing here is called “{filter.trim()}”.</p><button className="text" onClick={onClear}>Show all files</button></div>
      ) : <p className="none">Nothing in here yet. Files show up as soon as you add them.</p>)}
    </div>
  );
}
