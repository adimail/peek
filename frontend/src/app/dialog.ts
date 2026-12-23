import {useEffect, useRef} from "react";

let press = {x: 0, y: 0, at: -1e9};
addEventListener("pointerdown", e => { press = {x: e.clientX, y: e.clientY, at: performance.now()}; }, true);

/** A dialog that opens from what was clicked, or from its own middle after a key. */
export function useDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    if (performance.now() - press.at < 900) el.style.transformOrigin = `${press.x - el.offsetLeft}px ${press.y - el.offsetTop}px`;
  }, []);
  return ref;
}
