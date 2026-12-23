import {useEffect, useRef, useState} from "react";
import {useDialog} from "./dialog";
import {Icon} from "./icons";
import {brief, copyText, keep, kept} from "./lib";
import {busy, count, human, receiver} from "./sharing";
import type {Shared, ShareInfo, Sharing, Transfer} from "./sharing";

interface Props { path: string; sharing: Sharing; onStop: (share: Shared) => void; onClose: () => void }

/** One path for all dark squares, so even a big code is a single shape to draw. */
function Code({rows}: {rows: string[]}) {
  let d = "";
  rows.forEach((row, y) => { for (const run of row.matchAll(/1+/g)) d += `M${run.index} ${y}h${run[0].length}v1h-${run[0].length}z`; });
  return (
    <svg className="code" viewBox={`0 0 ${rows.length} ${rows.length}`} shapeRendering="crispEdges" role="img" aria-label="QR code for the link">
      <path d={d}/>
    </svg>
  );
}

function TransferRow({t, onCancel}: {t: Transfer; onCancel: () => void}) {
  const left = t.speed > 0 ? Math.ceil((t.total - t.done) / t.speed) : 0, to = receiver(t.device);
  const detail = {
    running: `To ${to}. ${human(t.done)} of ${human(t.total)}, ${human(t.speed)}/s${left > 5 ? `, ${left < 90 ? left + " s" : Math.round(left / 60) + " min"} left` : ""}`,
    done: `On ${to} now. ${human(t.total)}${t.total > 5e6 ? ` at ${human(t.speed)}/s` : ""}`,
    failed: `Didn’t get to ${to}. The link still works, so try again there.`,
    stopped: `Stopped on its way to ${to}.`,
  }[t.status];
  return (
    <li className={"transfer " + t.status}>
      <Icon name={t.status === "done" ? "check" : "upload"}/>
      <div>
        <b title={t.title}>{t.title || "Files"}</b>
        <small>{detail}</small>
        {busy(t) && <span className="meter"><i style={{transform: `scaleX(${t.total ? t.done / t.total : 0})`}}/></span>}
      </div>
      {busy(t) && <button className="tool" title={`Stop sending to ${to}`} aria-label={`Stop sending ${t.title} to ${to}`} onClick={onCancel}><Icon name="close"/></button>}
    </li>
  );
}

export function ShareDialog({path, sharing, onStop, onClose}: Props) {
  const {state, start} = sharing;
  const dialog = useDialog();
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [error, setError] = useState("");
  const [problem, setProblem] = useState("");
  const [at, setAt] = useState(0);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const close = () => dialog.current?.close();

  useEffect(() => {
    let left = false;
    setInfo(null); setError(""); setAt(0);
    start(path).then(info => {
      if (left) return;
      setInfo(info);
      // Whoever needed another address last time needs it again.
      setAt(Math.max(0, info.links.findIndex(l => new URL(l.url).hostname === kept("address", ""))));
    }, e => { if (!left) setError(e.message); });
    return () => { left = true; };
  }, [path, start]);

  const link = info?.links[at];
  const other = () => {
    const next = (at + 1) % info!.links.length;
    setAt(next);
    keep("address", new URL(info!.links[next].url).hostname);
  };

  // What was stopped stays in its place, with a way back, until the dialog closes.
  const seen = useRef(new Map<string, Shared>()), [stopped, setStopped] = useState<ReadonlySet<string>>(new Set());
  for (const s of state.shares) if (info && s.id !== info.id) seen.current.set(s.id, s);
  const live = new Set(state.shares.map(s => s.id));
  const others = info ? [...seen.current.values()].filter(s => live.has(s.id) || stopped.has(s.id)) : [];
  const mark = (id: string, on: boolean) => setStopped(old => { const next = new Set(old); if (on) next.add(id); else next.delete(id); return next; });
  const flip = (s: Shared) => {
    const stop = !stopped.has(s.id);
    setProblem("");
    mark(s.id, stop);
    sharing[stop ? "stop" : "resume"](s.id).catch(e => {
      mark(s.id, !stop);
      setProblem(stop ? `Couldn’t stop sharing ${brief(s.name)}, so its link still works. ${e.message}` : `Couldn’t share ${brief(s.name)} again. ${e.message}`);
    });
  };

  const mine = state.transfers.filter(t => t.share === info?.id), moving = mine.filter(busy).length;
  const copy = () => copyText(link!.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }, () => {
    field.current!.select();
    setProblem("Your browser didn’t allow copying. The link is selected, so you can copy it with the keyboard.");
  });
  const name = info?.name ?? (path.split("/").filter(Boolean).pop() || "this folder");
  return (
    <dialog ref={dialog} className="sheet-dialog share" aria-labelledby="share-title" onClose={onClose}
            onClick={e => { if (e.target === dialog.current) close(); }}>
      <header>
        <div>
          <h2 id="share-title">Share {brief(name, 80)}</h2>
          <p>{info ? `${info.folder ? count(info.count, "file") + ", " : ""}${human(info.size)}` : error ? "" : "Getting your link ready"}</p>
        </div>
        <button className="tool" onClick={close} aria-label="Close" title="Close (Esc)"><Icon name="close"/></button>
      </header>
      {error || (info && !info.links.length) ? (
        <p className="problem" role="alert">{error ? `Couldn’t share this. ${error}` : "You’re not connected to a network. Join a Wi-Fi network, then share again."}</p>
      ) : (
        <div className="ways">
          <div className="scan">
            <div className="paper">{link ? <Code rows={link.qr} key={link.url}/> : <div className="bone"/>}</div>
            <p>Scan with a phone on the same Wi-Fi</p>
          </div>
          <div className="others">
            <h3>Or open this link</h3>
            <div className="link">
              <input ref={field} readOnly value={link?.url ?? ""} aria-label="Link" onFocus={e => e.target.select()}/>
              <button className={copied ? "done" : ""} disabled={!link} onClick={copy}><span role="status">{copied ? "Copied" : "Copy"}</span></button>
            </div>
            {info && info.links.length > 1 && (
              <button className="text" onClick={other}>Not opening? Try this computer’s other address</button>)}
            <p className="hint">Opens on any phone or computer on this network.{info?.folder && " The folder downloads as one zip."}</p>

            {others.length > 0 && <>
              <h3>Also sharing</h3>
              <ul className="also">
                {others.map(s => {
                  const off = stopped.has(s.id);
                  return (
                    <li key={s.id} className={off ? "off" : ""}><Icon name={s.folder ? "folder" : "file"}/>
                      <span title={s.name}>{off && "Stopped sharing "}{s.name}</span>
                      <button className="text" aria-label={off ? `Share ${s.name} again` : `Stop sharing ${s.name}`} onClick={() => flip(s)}>{off ? "Undo" : "Stop"}</button></li>);
                })}
              </ul>
            </>}
          </div>
        </div>
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
      {mine.length > 0 && <ul className="transfers">{mine.slice(0, 4).map(t => (
        <TransferRow key={t.id} t={t} onCancel={() => sharing.cancel(t.id).catch(e => setProblem(`Couldn’t stop that download. ${e.message}`))}/>))}</ul>}
      {!error && (
        <footer>
          <p>Anyone on this network with the link can download it.{info?.folder && !info.all && " Git-ignored files are left out."}</p>
          <button className="stop" disabled={!info} onClick={() => { onStop({id: info!.id, name: info!.name, folder: info!.folder}); close(); }}>
            {moving ? `Stop sharing and ${count(moving, "download")}` : "Stop sharing"}</button>
        </footer>
      )}
    </dialog>
  );
}
