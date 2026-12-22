import {useEffect, useRef, useState} from "react";
import {Icon} from "./icons";
import {copyText} from "./lib";
import {busy, files, human} from "./sharing";
import type {ShareInfo, ShareState, Transfer} from "./sharing";

type Act = (data: Record<string, unknown>) => Promise<unknown>;
interface Props { path: string; state: ShareState; act: Act; onClose: () => void }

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

const outcome = {done: "", failed: "Did not finish", stopped: "Stopped"};

function TransferRow({t, act}: {t: Transfer; act: Act}) {
  const left = t.speed > 0 ? Math.ceil((t.total - t.done) / t.speed) : 0;
  const detail = t.status === "running"
    ? `${human(t.done)} of ${human(t.total)}, ${human(t.speed)}/s${left > 5 ? `, ${left < 90 ? left + " s" : Math.round(left / 60) + " min"} left` : ""}`
    : t.status === "done" ? human(t.total) + (t.total > 5e6 ? ` at ${human(t.speed)}/s` : "") : outcome[t.status];
  return (
    <li className={"transfer " + t.status}>
      <Icon name={t.status === "done" ? "check" : "upload"}/>
      <div>
        <b>{t.title || "Files"}</b>
        <small>to {t.device}. {detail}</small>
        {busy(t) && <span className="meter"><i style={{transform: `scaleX(${t.total ? t.done / t.total : 0})`}}/></span>}
      </div>
      {busy(t) && <button className="tool" title="Cancel" aria-label="Cancel" onClick={() => act({action: "cancel", id: t.id})}><Icon name="close"/></button>}
    </li>
  );
}

export function ShareDialog({path, state, act, onClose}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [error, setError] = useState("");
  const [at, setAt] = useState(0);
  const [copied, setCopied] = useState(false);
  const close = () => dialog.current?.close();

  useEffect(() => { dialog.current!.showModal(); }, []);
  useEffect(() => {
    let gone = false;
    setInfo(null); setError(""); setAt(0);
    act({action: "start", path: path || "."}).then(
      r => { if (!gone) setInfo(r as ShareInfo); }, e => { if (!gone) setError(e.message); });
    return () => { gone = true; };
  }, [path, act]);

  const link = info?.links[at];
  const others = info ? state.shares.filter(s => s.id !== info.id) : [];
  const mine = state.transfers.filter(t => t.share === info?.id);
  const copy = () => copyText(link!.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }, () => {});
  return (
    <dialog ref={dialog} className="sheet-dialog share" aria-labelledby="share-title" onClose={onClose}
            onClick={e => { if (e.target === dialog.current) close(); }}>
      <header>
        <div>
          <h2 id="share-title">Share {info?.name ?? (path.split("/").filter(Boolean).pop() || "this folder")}</h2>
          <p>{info ? `${info.folder ? files(info.count) + ", " : ""}${human(info.size)}` : error ? "" : "Getting it ready"}</p>
        </div>
        <button className="tool" onClick={close} aria-label="Close" title="Close"><Icon name="close"/></button>
      </header>
      {error || (info && !info.links.length) ? (
        <p className="problem">{error || "This computer is not connected to a network. Join a Wi-Fi network and try again."}</p>
      ) : (
        <div className="ways">
          <div className="scan">
            <div className="paper">{link ? <Code rows={link.qr} key={link.url}/> : <div className="bone"/>}</div>
            <p>Scan with a phone on the same Wi-Fi</p>
          </div>
          <div className="others">
            <h3>Or open this link</h3>
            <div className="link">
              <input readOnly value={link?.url ?? ""} aria-label="Link" onFocus={e => e.target.select()}/>
              <button className={copied ? "done" : ""} disabled={!link} onClick={copy}>{copied ? "Copied" : "Copy"}</button>
            </div>
            {info && info.links.length > 1 && (
              <button className="text" onClick={() => setAt((at + 1) % info.links.length)}>
                Not opening? Try this computer’s other address
              </button>)}

            <p className="hint">Opens on any phone or computer on this network.{info?.folder && " The folder downloads as one zip."}</p>

            {others.length > 0 && <>
              <h3>Also sharing</h3>
              <ul className="also">
                {others.map(s => (
                  <li key={s.id}><Icon name={s.folder ? "folder" : "file"}/><span>{s.name}</span>
                    <button className="text" aria-label={`Stop sharing ${s.name}`} onClick={() => act({action: "stop", id: s.id}).catch(() => {})}>Stop</button></li>))}
              </ul>
            </>}
          </div>
        </div>
      )}
      {mine.length > 0 && <ul className="transfers">{mine.slice(0, 4).map(t => <TransferRow key={t.id} t={t} act={act}/>)}</ul>}
      {info && (
        <footer>
          <p>Anyone on this network with the link can download it.{info.folder && !info.all && " Git-ignored files are left out."}</p>
          <button className="stop" onClick={() => { act({action: "stop", id: info.id}).catch(() => {}); close(); }}>Stop sharing</button>
        </footer>
      )}
    </dialog>
  );
}
