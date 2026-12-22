import {useEffect, useRef, useState} from "react";
import type {ReactNode} from "react";

/** A toolbar button with a panel under it. */
export function Popover({label, button, className = "", children}: {label: string; button: ReactNode; className?: string; children: ReactNode}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!box.current!.contains(e.target as globalThis.Node)) setOpen(false); };
    // Focus moving into the preview means a click there; leaving the window does not.
    const away = () => setTimeout(() => { if (document.activeElement?.tagName === "IFRAME") setOpen(false); });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); box.current!.querySelector("button")!.focus(); }
    };
    addEventListener("pointerdown", outside);
    addEventListener("blur", away);
    addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", outside); removeEventListener("blur", away); removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className={"pop " + className} ref={box}>
      <button className="tool" title={label} aria-label={label} aria-expanded={open} onClick={() => setOpen(!open)}>{button}</button>
      <div className={"popover" + (open ? " open" : "")} inert={!open}>{children}</div>
    </div>
  );
}
