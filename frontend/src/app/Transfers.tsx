import {useEffect, useRef, useState} from "react";
import {Icon} from "./icons";
import {Popover} from "./Popover";
import {busy, files, human} from "./sharing";
import type {Offer, ShareState, Transfer} from "./sharing";

type Act = (data: Record<string, unknown>) => Promise<unknown>;

const words: Record<Transfer["status"], string> = {
  starting: "Starting", waiting: "Waiting for them to accept", running: "", done: "Done", failed: "Did not finish",
  declined: "They declined", unanswered: "No answer", stopped: "Stopped", cancelled: "Cancelled",
};

export function TransferRow({t, act}: {t: Transfer; act: Act}) {
  const share = t.total ? t.done / t.total : t.status === "done" ? 1 : 0;
  const left = t.speed > 0 ? Math.ceil((t.total - t.done) / t.speed) : 0;
  const detail = t.status === "running"
    ? `${human(t.done)} of ${human(t.total)}, ${human(t.speed)}/s${left > 5 ? `, ${left < 90 ? left + " s" : Math.round(left / 60) + " min"} left` : ""}`
    : t.status === "done" ? human(t.total) + (t.total > 5e6 ? ` at ${human(t.speed)}/s` : "")
    : t.error || words[t.status];
  return (
    <li className={"transfer " + t.status}>
      <Icon name={t.status === "done" ? "check" : t.way === "in" ? "download" : "upload"}/>
      <div>
        <b>{t.title || "Files"}</b>
        <small>{t.way === "in" ? (t.device === "Link" ? "" : `from ${t.device}. `) : `to ${t.device}. `}{detail}</small>
        {busy(t) && <span className="meter"><i style={{transform: `scaleX(${share})`}}/></span>}
      </div>
      {busy(t) ? <button className="tool" title="Cancel" aria-label="Cancel" onClick={() => act({action: "cancel", id: t.id})}><Icon name="close"/></button>
        : t.way === "in" && t.status === "done" && <button className="text" onClick={() => act({action: "reveal", id: t.id}).catch(() => {})}>Show</button>}
    </li>
  );
}

export function Transfers({state, act}: {state: ShareState; act: Act}) {
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const running = state.transfers.filter(busy).length;
  const attempt = (data: Record<string, unknown>) => { setError(""); return act(data).catch(e => { setError(e.message); throw e; }); };
  return (
    <Popover className="receive" label="Receive" button={<><Icon name="nearby"/>
      {(running > 0 || state.visible || state.shares.length > 0) && <span className={"live-dot" + (running ? " moving" : "")}/>}</>}>
      <label className="switch">
        <span><b>Receive from nearby</b><small>{state.visible ? `Visible as ${state.name}` : "Computers running peek can offer you files"}</small></span>
        <input type="checkbox" role="switch" checked={state.visible} onChange={e => attempt({action: "visible", on: e.target.checked}).catch(() => {})}/>
      </label>
      <form className="link" onSubmit={e => { e.preventDefault(); if (link.trim()) attempt({action: "receive", link}).then(() => setLink(""), () => {}); }}>
        <input value={link} onChange={e => setLink(e.target.value)} placeholder="Or paste a peek link" aria-label="peek link" spellCheck={false}/>
        <button disabled={!link.trim()}>Get</button>
      </form>
      {error && <p className="problem">{error}</p>}
      {state.shares.length > 0 && <>
        <h3>Sharing now</h3>
        <ul className="peers">
          {state.shares.map(s => (
            <li key={s.id}><Icon name={s.folder ? "folder" : "file"}/><span>{s.name}</span>
              <button className="text" onClick={() => attempt({action: "stop", id: s.id}).catch(() => {})}>Stop</button></li>))}
        </ul>
      </>}
      {state.transfers.length > 0 && <>
        <h3>Transfers {running === 0 && <button className="text" onClick={() => act({action: "clear"})}>Clear</button>}</h3>
        <ul className="transfers">{state.transfers.map(t => <TransferRow key={t.id} t={t} act={act}/>)}</ul>
      </>}
      <p className="hint">Files are saved to {state.folder.split(/[\\/]/).pop() || "Downloads"}.</p>
    </Popover>
  );
}

/** Files on their way in, from accepting them until a moment after they arrive. */
function Incoming({t, act, onDone}: {t: Transfer; act: Act; onDone: () => void}) {
  const over = !busy(t);
  useEffect(() => {
    if (!over) return;
    const timer = setTimeout(onDone, 9000);
    return () => clearTimeout(timer);
  }, [over]);
  return <div className="offer arriving"><ul className="transfers"><TransferRow t={t} act={act}/></ul>
    {over && <button className="tool" title="Close" aria-label="Close" onClick={onDone}><Icon name="close"/></button>}</div>;
}

/** Another computer wants to send something. Stays until answered. */
export function Offers({offers, transfers, ready, act}: {offers: Offer[]; transfers: Transfer[]; ready: boolean; act: Act}) {
  const [closed, setClosed] = useState<string[]>([]);
  const old = useRef<Set<string> | null>(null); // finished before this page opened
  if (ready && !old.current) old.current = new Set(transfers.filter(t => !busy(t)).map(t => t.id));
  const incoming = transfers.filter(t => t.way === "in" && old.current && !old.current.has(t.id) && !closed.includes(t.id));
  return (
    <div className="offers" aria-live="assertive">
      {incoming.slice(0, 3).map(t => <Incoming key={t.id} t={t} act={act} onDone={() => setClosed(c => [...c, t.id])}/>)}
      {offers.map(o => (
        <div className="offer" key={o.id} role="alertdialog" aria-label="Incoming files">
          <p><b>{o.device}</b> wants to send you</p>
          <div className="what"><Icon name={o.folder ? "folder" : "file"}/><b>{o.title}</b>
            <small>{o.folder ? files(o.count) + ", " : ""}{human(o.size)}</small></div>
          <div className="choices">
            <button onClick={() => act({action: "answer", id: o.id, accept: false}).catch(() => {})}>Decline</button>
            <button className="primary" onClick={() => act({action: "answer", id: o.id, accept: true}).catch(() => {})}>Accept</button>
          </div>
        </div>))}
    </div>
  );
}
