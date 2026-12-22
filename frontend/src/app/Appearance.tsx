import {Icon} from "./icons";
import type {IconName} from "./icons";
import type {Prefs} from "./lib";
import {Popover} from "./Popover";

interface Props { prefs: Prefs; onChange: (change: Partial<Prefs>) => void }

const themes: [Prefs["theme"], string, IconName][] = [["light", "Light", "sun"], ["dark", "Dark", "moon"], ["system", "System", "auto"]];
const fonts: [Prefs["font"], string][] = [["serif", "Serif"], ["sans", "Sans"], ["mono", "Mono"]];

export function Appearance({prefs, onChange}: Props) {
  const themeAt = themes.findIndex(t => t[0] === prefs.theme), fontAt = fonts.findIndex(f => f[0] === prefs.font);
  return (
    <Popover className="appearance" label="Appearance" button={<span className="letters">Aa</span>}>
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
      <label className="switch">
        <span>Wide pages</span>
        <input type="checkbox" role="switch" checked={prefs.wide} onChange={e => onChange({wide: e.target.checked})}/>
      </label>
    </Popover>
  );
}
