import {useCallback, useEffect, useRef, useState} from "react";

export interface Note { text: string; undo?: () => void }

/** For news from elsewhere: a button that was pressed shows its own result. */
export function useToast() {
  const [note, setNote] = useState<Note>({text: ""});
  const [shown, setShown] = useState(false);
  const timer = useRef(0);
  const rest = useCallback((time: number) => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setShown(false), time);
  }, []);
  const say = useCallback((text: string, undo?: () => void) => {
    setNote({text, undo});
    setShown(true);
    rest(undo ? 8000 : Math.max(2200, text.length * 70)); // long enough to read
  }, [rest]);
  return {note, shown, say, rest, hide: useCallback(() => setShown(false), []), hold: useCallback(() => clearTimeout(timer.current), [])};
}

export function Toast({toast: {note, shown, rest, hide, hold}, mod}: {toast: ReturnType<typeof useToast>; mod: string}) {
  const undo = useCallback(() => { hide(); note.undo?.(); }, [hide, note]);
  useEffect(() => {
    if (!shown || !note.undo) return;
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if ((e.target as Element).closest?.("input:not([type=range],[type=checkbox])")) return; // that undoes the typing
      e.preventDefault();
      undo();
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [shown, note, undo]);
  return (
    <div className={"toast" + (shown ? " show" : "")} inert={!shown} onPointerEnter={hold} onPointerLeave={() => rest(2500)}
         onFocus={hold} onBlur={() => rest(2500)}>
      <span role="status">{shown ? note.text : ""}</span>
      <span className="ghost" aria-hidden>{shown ? "" : note.text}</span>
      {note.undo && <button onClick={undo} title={`Undo (${mod}Z)`}>Undo</button>}
    </div>
  );
}
