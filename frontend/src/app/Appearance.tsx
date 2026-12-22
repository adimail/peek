import {useEffect, useRef, useState} from "react";
import {Icon} from "./icons";
import type {IconName} from "./icons";
import type {Prefs} from "./lib";

interface Props { prefs: Prefs; onChange: (change: Partial<Prefs>) => void }

const themes: [Prefs["theme"], string, IconName][] = [["light", "Light", "sun"], ["dark", "Dark", "moon"], ["system", "System", "auto"]];
const fonts: [Prefs["font"], string][] = [["serif", "Serif"], ["sans", "Sans"], ["mono", "Mono"]];

export function Appearance({prefs, onChange}: Props) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!box.current!.contains(e.target as globalThis.Node)) setOpen(false); };
    const away = () => setOpen(false); // the pointer went into the preview
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    addEventListener("pointerdown", outside);
    addEventListener("blur", away);
    addEventListener("keydown", key);
    return () => { removeEventListener("pointerdown", outside); removeEventListener("blur", away); removeEventListener("keydown", key); };
  }, [open]);

  const themeAt = themes.findIndex(t => t[0] === prefs.theme), fontAt = fonts.findIndex(f => f[0] === prefs.font);
  return (
    <div className="appearance" ref={box}>
      <button className="tool letters" title="Appearance" aria-label="Appearance" aria-expanded={open} onClick={() => setOpen(!open)}>Aa</button>
      <div className={"popover" + (open ? " open" : "")} inert={!open}>
        <div className="segments" role="group" aria-label="Theme" style={{"--at": themeAt} as object}>
          {themes.map(([value, label, icon]) => (
            <button key={value} aria-pressed={prefs.theme === value} onClick={() => onChange({theme: value})}>
              <Icon name={icon}/>{label}
            </button>))}
        </div>
        <div className="segments fonts" role="group" aria-label="Reading font" style={{"--at": fontAt} as object}>
          {fonts.map(([value, label]) => (
            <button key={value} className={value} aria-pressed={prefs.font === value} onClick={() => onChange({font: value})}>
              <b>Ag</b>{label}
            </button>))}
        </div>
        <label className="size">
          <span>Text size</span>
          <input type="range" min={13} max={24} value={prefs.size} onChange={e => onChange({size: +e.target.value})}/>
          <output>{prefs.size}</output>
        </label>
      </div>
    </div>
  );
}
