import {useEffect, useRef, useState} from "react";
import {Icon} from "./icons";
import {copyText} from "./lib";
import {ask, files, human} from "./sharing";
import type {Peer, ShareInfo, ShareState} from "./sharing";
import {TransferRow} from "./Transfers";

interface Props { path: string; state: ShareState; act: (data: Record<string, unknown>) => Promise<unknown>; onClose: () => void }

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

export function ShareDialog({path, state, act, onClose}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [error, setError] = useState("");
  const [at, setAt] = useState(0);
  const [peers, setPeers] = useState<Peer[] | null>(null);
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

  // Keep looking for computers while the dialog is open.
  useEffect(() => {
    let gone = false, timer = 0;
    const look = async () => {
      const found = await ask<Peer[]>({action: "find"}).catch(() => []);
      if (gone) return;
      setPeers(found);
      timer = window.setTimeout(look, 1500);
    };
    look();
    return () => { gone = true; clearTimeout(timer); };
  }, []);

  const link = info?.links[at];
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
            <h3>Any browser</h3>
            <div className="link">
              <input readOnly value={link?.url ?? ""} aria-label="Link" onFocus={e => e.target.select()}/>
              <button className={copied ? "done" : ""} disabled={!link} onClick={copy}>{copied ? "Copied" : "Copy"}</button>
            </div>
            {info && info.links.length > 1 && (
              <button className="text" onClick={() => setAt((at + 1) % info.links.length)}>
                Not opening? Try this computer’s other address
              </button>)}

            <h3>Computers with peek <span className={"radar" + (peers === null ? " first" : "")} aria-hidden="true"/></h3>
            {peers?.length ? (
              <ul className="peers">
                {peers.map(peer => {
                  const sending = mine.find(t => t.device === peer.name && (t.status === "waiting" || t.status === "running"));
                  return (
                    <li key={peer.id}>
                      <Icon name="computer"/><span>{peer.name}</span>
                      <button className="primary" disabled={!info || !!sending}
                              onClick={() => act({action: "send", id: info!.id, peer: peer.id}).catch(e => setError(e.message))}>
                        {sending?.status === "waiting" ? "Asking" : sending ? "Sending" : "Send"}
                      </button>
                    </li>);
                })}
              </ul>
            ) : (
              <p className="hint">{peers === null ? "Looking nearby" : <>None yet. On the other computer, open peek and turn on
                {" "}<b>Receive</b>, or run <code>peek receive</code>.</>}</p>
            )}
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
