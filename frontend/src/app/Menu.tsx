import {useEffect, useLayoutEffect, useRef, useState} from "react";
import type {KeyboardEvent} from "react";
import {Icon} from "./icons";
import type {IconName} from "./icons";

export interface Item {
  icon: IconName; label: string; keys?: string;
  done?: string; // said in the item itself once run() is through, as in "Copied"
  run: () => unknown;
}
/** null draws a line. from is the button that the menu belongs to, if any. */
export interface MenuAt { x: number; y: number; items: (Item | null)[]; from?: Element }

export function Menu({menu, onClose}: {menu: MenuAt; onClose: () => void}) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({left: menu.x, top: menu.y, transformOrigin: "0 0"});
  const [ran, setRan] = useState({at: -1, done: false});
  useLayoutEffect(() => {
    const {offsetWidth: w, offsetHeight: h} = box.current!;
    const left = Math.max(8, Math.min(menu.x, innerWidth - w - 8)), top = Math.max(8, menu.y + h > innerHeight - 8 ? menu.y - h : menu.y);
    // It grows out of the button, or out of the place that was clicked.
    const button = menu.from?.getBoundingClientRect();
    const x = button ? button.x + button.width / 2 : menu.x, y = button ? button.y + button.height / 2 : menu.y;
    setPlace({left, top, transformOrigin: `${x - left}px ${y - top}px`});
    setRan({at: -1, done: false});
    const before = document.activeElement as HTMLElement | null;
    box.current!.querySelector("button")!.focus({preventScroll: true});
    return () => before?.focus?.({preventScroll: true});
  }, [menu]);
  useEffect(() => {
    // The button itself closes its menu with the click that follows.
    const outside = (e: Event) => { const at = e.target as globalThis.Node; if (!box.current?.contains(at) && !menu.from?.contains(at)) onClose(); };
    addEventListener("pointerdown", outside, true);
    addEventListener("blur", onClose);
    addEventListener("resize", onClose);
    return () => { removeEventListener("pointerdown", outside, true); removeEventListener("blur", onClose); removeEventListener("resize", onClose); };
  }, [menu, onClose]);
  useEffect(() => {
    if (!ran.done) return;
    const timer = setTimeout(onClose, 700);
    return () => clearTimeout(timer);
  }, [ran, onClose]);

  const run = (item: Item, at: number) => {
    if (!item.done) { onClose(); return item.run(); }
    if (ran.at >= 0) return;
    setRan({at, done: false});
    Promise.resolve(item.run()).then(() => setRan({at, done: true}), onClose);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const buttons = [...box.current!.querySelectorAll("button")], at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = {ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1}[e.key];
    if (to !== undefined) { e.preventDefault(); buttons.at(to % buttons.length)!.focus(); }
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); onClose(); }
    e.stopPropagation();
  };
  return (
    <div className="menu" role="menu" ref={box} style={place} onKeyDown={onKeyDown} onContextMenu={e => e.preventDefault()}>
      {menu.items.map((item, i) => {
        if (!item) return <hr key={i}/>;
        const done = ran.done && ran.at === i;
        return (
          <button key={i} role="menuitem" className={done ? "done" : ran.at === i ? "busy" : ""}
                  onPointerEnter={e => e.currentTarget.focus({preventScroll: true})} onClick={() => run(item, i)}>
            <Icon name={done ? "check" : item.icon}/><span role={item.done && "status"}>{done ? item.done : item.label}</span>{item.keys && <kbd>{item.keys}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
