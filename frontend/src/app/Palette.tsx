import {useDeferredValue, useEffect, useMemo, useRef, useState} from "react";
import {FileIcon} from "./icons";
import {fuzzy} from "./lib";

interface Props { files: string[]; recent: string[]; onPick: (path: string) => void; onHover: (path: string) => void; onClose: () => void }

function Marked({text, hits}: {text: string; hits: Set<number>}) {
  const parts: {on: boolean; text: string}[] = [];
  for (let i = 0; i < text.length; i++) {
    const on = hits.has(i), last = parts.at(-1);
    if (last?.on === on) last.text += text[i]; else parts.push({on, text: text[i]});
  }
  return <>{parts.map((p, i) => p.on ? <mark key={i}>{p.text}</mark> : p.text)}</>;
}

export function Palette({files, recent, onPick, onHover, onClose}: Props) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null), list = useRef<HTMLUListElement>(null);
  const q = useDeferredValue(query.toLowerCase().replaceAll(" ", ""));

  const results = useMemo(() => {
    if (!q) {
      const known = new Set(files), seen = recent.filter(f => known.has(f));
      return [...new Set([...seen, ...files.slice(0, 40)])].slice(0, 40).map(path => ({path, score: 0, hits: [] as number[]}));
    }
    return files.flatMap(path => { const m = fuzzy(q, path); return m ? [{path, ...m}] : []; })
      .sort((a, b) => b.score - a.score).slice(0, 40);
  }, [q, files, recent]);

  useEffect(() => { dialog.current!.showModal(); }, []);
  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({block: "nearest"});
    if (results[at]) onHover(results[at].path);
  }, [at, results, onHover]);

  const move = (by: number) => setAt(i => (i + by + results.length) % (results.length || 1));
  return (
    <dialog ref={dialog} className="palette" aria-label="Open a file" onClose={onClose}
            onClick={e => { if (e.target === dialog.current) dialog.current.close(); }}>
      <input autoFocus value={query} placeholder="Open a file" aria-label="File name" autoComplete="off" spellCheck={false}
             role="combobox" aria-expanded aria-controls="found" aria-activedescendant={"found-" + at}
             onChange={e => setQuery(e.target.value)}
             onKeyDown={e => {
               if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
               else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
               else if (e.key === "Enter" && results[at]) { onPick(results[at].path); dialog.current!.close(); }
             }}/>
      <ul ref={list} id="found" role="listbox">
        {results.map(({path, hits}, i) => {
          const cut = path.lastIndexOf("/") + 1, set = new Set(hits);
          return (
            <li key={path} id={"found-" + i} role="option" aria-selected={i === at} className={i === at ? "on" : ""}
                onPointerMove={() => setAt(i)} onClick={() => { onPick(path); dialog.current!.close(); }}>
              <FileIcon path={path}/>
              <span><Marked text={path.slice(cut)} hits={new Set(hits.map(h => h - cut))}/></span>
              <small><Marked text={path.slice(0, cut)} hits={set}/></small>
            </li>
          );
        })}
      </ul>
      {!results.length && <p className="none">No files match “{query}”</p>}
    </dialog>
  );
}
