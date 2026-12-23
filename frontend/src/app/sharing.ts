import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {api} from "./lib";

export interface Transfer {
  id: string; share: string; device: string; title: string;
  status: "running" | "done" | "failed" | "stopped"; done: number; total: number; speed: number;
}
export interface Shared { id: string; name: string; folder: boolean }
export interface ShareState { shares: Shared[]; transfers: Transfer[] }
export interface ShareInfo {
  id: string; name: string; folder: boolean; all: boolean; count: number; size: number; links: {url: string; qr: string[]}[];
}
export interface Sharing {
  state: ShareState;
  start: (path: string) => Promise<ShareInfo>;
  stop: (id: string) => Promise<unknown>;
  resume: (id: string) => Promise<unknown>; // at the same link
  cancel: (id: string) => Promise<unknown>;
}

export const busy = (t: Transfer) => t.status === "running";

async function ask<T>(data: Record<string, unknown>): Promise<T> {
  const response = await fetch(api + "share", {method: "POST", body: JSON.stringify(data)}).catch(() => null);
  if (!response) throw new Error("peek has stopped. Run it again in your terminal.");
  if (!response.ok) throw new Error("Reload this page, then try again.");
  const result = await response.json();
  if (result.error) throw new Error(result.error);
  return result;
}

export const nothing: ShareState = {shares: [], transfers: []};

/** What is being shared, and who is downloading it. Asks often only while something is going on. */
export function useSharing(watching: boolean): Sharing {
  const [known, setKnown] = useState(nothing);
  // Asked to end, but not confirmed yet. They show as ended at once, and come back if that fails.
  const [ending, setEnding] = useState<ReadonlySet<string>>(new Set());
  const timer = useRef(0), last = useRef("");
  const refresh = useCallback(async () => {
    try {
      const text = await (await fetch(api + "share")).text();
      if (text !== last.current) { last.current = text; setKnown(JSON.parse(text)); }
    } catch {}
  }, []);

  const moving = known.transfers.some(busy);
  const alive = watching || moving || known.shares.length > 0;
  useEffect(() => {
    let stopped = false;
    const loop = async () => {
      await refresh();
      if (alive && !stopped) timer.current = window.setTimeout(loop, moving ? 250 : 1000);
    };
    loop();
    return () => { stopped = true; clearTimeout(timer.current); };
  }, [alive, moving, refresh]);

  const act = useCallback(async <T,>(data: Record<string, unknown>) => {
    try { return await ask<T>(data); } finally { await refresh(); }
  }, [refresh]);
  const end = useCallback(async (action: "stop" | "cancel", id: string) => {
    setEnding(old => new Set(old).add(id));
    try { return await act({action, id}); }
    finally { setEnding(old => { const next = new Set(old); next.delete(id); return next; }); }
  }, [act]);

  const state = useMemo<ShareState>(() => !ending.size ? known : {
    shares: known.shares.filter(s => !ending.has(s.id)),
    transfers: known.transfers.map(t => busy(t) && (ending.has(t.id) || ending.has(t.share)) ? {...t, status: "stopped"} : t),
  }, [known, ending]);
  // These stay the same while the state changes, so that effects can depend on them.
  const actions = useMemo(() => ({
    start: (path: string) => act<ShareInfo>({action: "start", path: path || "."}),
    stop: (id: string) => end("stop", id),
    resume: (id: string) => act({action: "resume", id}),
    cancel: (id: string) => end("cancel", id),
  }), [act, end]);
  return useMemo(() => ({state, ...actions}), [state, actions]);
}

export function human(size: number) {
  for (const unit of ["B", "KB", "MB", "GB"]) {
    if (size < 1024 || unit === "GB") return unit === "B" ? `${size} B` : `${size.toFixed(size < 100 ? 1 : 0)} ${unit}`;
    size /= 1024;
  }
  return "";
}
export const count = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? "" : "s"}`;

const kinds: Record<string, string> = {iPhone: "an iPhone", iPad: "an iPad", Mac: "a Mac", "Android device": "an Android device",
  Windows: "a Windows computer", Linux: "a Linux computer", Browser: "a browser"};
/** Browsers tell only what they run on. Another peek tells its name. */
export const receiver = (device: string) => kinds[device] ?? device;
