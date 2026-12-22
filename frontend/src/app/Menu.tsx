import {useEffect, useLayoutEffect, useRef, useState} from "react";
import type {KeyboardEvent} from "react";
import {Icon} from "./icons";
import type {IconName} from "./icons";

export interface Item { icon: IconName; label: string; keys?: string; run: () => void }
export interface MenuAt { x: number; y: number; items: (Item | null)[] } // null draws a line

export function Menu({menu, onClose}: {menu: MenuAt; onClose: () => void}) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({left: menu.x, top: menu.y});
  useLayoutEffect(() => {
    const {offsetWidth: w, offsetHeight: h} = box.current!;
    setPlace({left: Math.max(8, Math.min(menu.x, innerWidth - w - 8)), top: Math.max(8, menu.y + h > innerHeight - 8 ? menu.y - h : menu.y)});
    const before = document.activeElement as HTMLElement | null;
    box.current!.querySelector("button")!.focus({preventScroll: true});
    return () => before?.focus?.({preventScroll: true});
  }, [menu]);
  useEffect(() => {
    const outside = (e: Event) => { if (!box.current?.contains(e.target as globalThis.Node)) onClose(); };
    addEventListener("pointerdown", outside, true);
    addEventListener("blur", onClose);
    addEventListener("resize", onClose);
    return () => { removeEventListener("pointerdown", outside, true); removeEventListener("blur", onClose); removeEventListener("resize", onClose); };
  }, [onClose]);
  const onKeyDown = (e: KeyboardEvent) => {
    const buttons = [...box.current!.querySelectorAll("button")], at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = {ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1}[e.key];
    if (to !== undefined) { e.preventDefault(); buttons.at(to % buttons.length)!.focus(); }
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); }
    e.stopPropagation();
  };
  return (
    <div className="menu" role="menu" ref={box} style={place} onKeyDown={onKeyDown} onContextMenu={e => e.preventDefault()}>
      {menu.items.map((item, i) => item ? (
        <button key={i} role="menuitem" onPointerEnter={e => e.currentTarget.focus({preventScroll: true})}
                onClick={() => { onClose(); item.run(); }}>
          <Icon name={item.icon}/><span>{item.label}</span>{item.keys && <kbd>{item.keys}</kbd>}
        </button>
      ) : <hr key={i}/>)}
    </div>
  );
}
