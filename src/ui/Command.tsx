import {useRef, useState} from "react";

export const INSTALL = "pipx install git+https://github.com/adimail/peek.git";

export function Command({text}: {text: string}) {
  const [label, setLabel] = useState("Copy"), code = useRef<HTMLElement>(null);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setLabel("Copied"); }
    catch { getSelection()?.selectAllChildren(code.current!); setLabel("Selected"); }
    setTimeout(() => setLabel("Copy"), 1600);
  };
  return <div className="command"><code ref={code}>{text}</code><button type="button" onClick={copy} aria-live="polite">{label}</button></div>;
}
