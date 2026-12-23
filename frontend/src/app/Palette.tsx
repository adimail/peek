import {useCallback, useDeferredValue, useEffect, useMemo, useRef, useState} from "react";
import {FileIcon, Icon} from "./icons";
import type {Item} from "./Menu";
import {fuzzy, tidy} from "./lib";

interface Props { commands: Item[]; files: string[]; recent: string[]; onPick: (path: string) => void; onHover: (path: string) => void; onClose: () => void }

interface Found { path: string; score: number; hits: number[]; command?: Item }

function Marked({text, hits}: {text: string; hits: Set<number>}) {
  const parts: {on: boolean; text: string}[] = [];
  for (let i = 0; i < text.length; i++) {
    const on = hits.has(i), last = parts.at(-1);
    if (last?.on === on) last.text += text[i]; else parts.push({on, text: text[i]});
  }
  return <>{parts.map((p, i) => p.on ? <mark key={i}>{p.text}</mark> : p.text)}</>;
}

export function Palette({commands, files, recent, onPick, onHover, onClose}: Props) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null), list = useRef<HTMLUListElement>(null);
  const typed = useDeferredValue(tidy(query));

  const search = useCallback((typed: string): Found[] => {
    const q = typed.replaceAll(" ", "");
    const words = typed.split(/\s+/);
    if (!q) {
      const known = new Set(files), seen = recent.filter(f => known.has(f));
      return [...new Set([...seen, ...files.slice(0, 40)])].slice(0, 40).map(path => ({path, score: 0, hits: []}));
    }
    const found: Found[] = commands.flatMap(command => {
      const label = command.label.toLowerCase(), places = words.map(w => (" " + label).indexOf(" " + w));
      if (places.includes(-1)) return [];
      return [{command, path: command.label, score: 130 - places[0], hits: places.flatMap((p, i) => Array.from(words[i], (_, k) => p + k))}];
    });
    return [...found, ...files.flatMap(path => { const m = fuzzy(path.toLowerCase().includes(typed) ? typed : q, path); return m ? [{path, ...m}] : []; })]
      .sort((a, b) => b.score - a.score).slice(0, 40);
  }, [files, recent, commands]);
  const results = useMemo(() => search(typed), [search, typed]);

  useEffect(() => { dialog.current!.showModal(); }, []);
  useEffect(() => setAt(0), [typed]);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({block: "nearest"});
    if (results[at] && !results[at].command) onHover(results[at].path);
  }, [at, results, onHover]);

  const pick = ({path, command}: Found) => {
    dialog.current!.close();
    if (command) command.run(); else onPick(path);
  };
  const move = (by: number) => setAt(i => (i + by + results.length) % (results.length || 1));
  return (
    <dialog ref={dialog} className="palette" aria-label="Open a file" onClose={onClose}
            onClick={e => { if (e.target === dialog.current) dialog.current.close(); }}>
      <input autoFocus value={query} placeholder="Open a file or run a command" aria-label="File or command" autoComplete="off" spellCheck={false}
             role="combobox" aria-expanded aria-controls="found" aria-activedescendant={"found-" + at}
             onChange={e => setQuery(e.target.value)}
             onKeyDown={e => {
               if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
               else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
               else if (e.key === "Enter") {
                 e.preventDefault(); // or it would also press a button in what opens
                 // On a busy computer the list may still be for fewer letters than were typed.
                 const now = tidy(query), choice = now === typed ? results[at] : search(now)[0];
                 if (choice) pick(choice);
               }
             }}/>
      <ul ref={list} id="found" role="listbox">
        {results.map((result, i) => {
          const {path, hits, command} = result;
          const cut = command ? 0 : path.lastIndexOf("/") + 1, set = new Set(hits);
          return (
            <li key={(command ? ">" : "") + path} id={"found-" + i} role="option" aria-selected={i === at} className={i === at ? "on" : ""}
                onPointerMove={() => setAt(i)} onClick={() => pick(result)}>
              {command ? <Icon name={command.icon}/> : <FileIcon path={path}/>}
              <span><Marked text={path.slice(cut)} hits={new Set(hits.map(h => h - cut))}/></span>
              {command ? command.keys && <kbd>{command.keys}</kbd> : <small><Marked text={path.slice(0, cut)} hits={set}/></small>}
            </li>
          );
        })}
      </ul>
      {!results.length && <p className="none">{!files.length && !typed ? "There are no files here yet."
        : <>Nothing is called “{query.trim()}”. Git-ignored files are left out, unless you start peek with <code>-a</code>.</>}</p>}
    </dialog>
  );
}
