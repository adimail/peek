import {useEffect, useRef} from "react";
import {Icon} from "./icons";

export function Help({mod, onClose}: {mod: string; onClose: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current!.showModal(); }, []);
  const keys: [string, string][] = [
    [`${mod}K`, "Open a file or run a command"], [`${mod}B`, "Show or hide the sidebar"], ["/", "Filter files"], ["S", "Share what is open"],
    ["↑ ↓", "Move through files and preview them"], ["← →", "Close or open a folder"], ["*", "Open a folder and everything in it"],
    ["?", "This list"],
  ];
  return (
    <dialog ref={dialog} className="sheet-dialog help" aria-labelledby="help-title" onClose={onClose}
            onClick={e => { if (e.target === dialog.current) dialog.current.close(); }}>
      <header><h2 id="help-title">Keyboard shortcuts</h2>
        <button className="tool" aria-label="Close" onClick={() => dialog.current!.close()}><Icon name="close"/></button></header>
      <dl>{keys.map(([key, what]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{what}</dd></div>)}</dl>
    </dialog>
  );
}
