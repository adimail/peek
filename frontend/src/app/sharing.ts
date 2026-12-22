import {useCallback, useEffect, useRef, useState} from "react";
import {api} from "./lib";

export interface Offer { id: string; device: string; ip: string; title: string; count: number; size: number; folder: boolean }
export interface Transfer {
  id: string; way: "in" | "out"; share?: string; device: string; title: string; error?: string; name?: string;
  status: "starting" | "waiting" | "running" | "done" | "failed" | "declined" | "unanswered" | "stopped" | "cancelled";
  done: number; total: number; speed: number;
}
export interface ShareState {
  name: string; visible: boolean; folder: string;
  shares: {id: string; name: string; folder: boolean}[]; offers: Offer[]; transfers: Transfer[];
}
export interface ShareInfo {
  id: string; name: string; folder: boolean; all: boolean; count: number; size: number; links: {url: string; qr: string[]}[];
}
export interface Peer { id: string; name: string }

export const busy = (t: Transfer) => t.status === "running" || t.status === "waiting" || t.status === "starting";

export async function ask<T>(data: Record<string, unknown>): Promise<T> {
  const response = await fetch(api + "share", {method: "POST", body: JSON.stringify(data)});
  if (!response.ok) throw new Error("peek is not running any more");
  const result = await response.json();
  if (result.error) throw new Error(result.error);
  return result;
}

const nothing: ShareState = {name: "", visible: false, folder: "", shares: [], offers: [], transfers: []};

/** What is being shared, sent and received. Asks often only while something is going on. */
export function useSharing(watching: boolean) {
  const [state, setState] = useState(nothing);
  const timer = useRef(0), last = useRef("");
  const refresh = useCallback(async () => {
    try {
      const text = await (await fetch(api + "share")).text();
      if (text !== last.current) { last.current = text; setState(JSON.parse(text)); }
    } catch {}
  }, []);

  const moving = state.transfers.some(busy);
  const alive = watching || moving || state.visible || state.shares.length > 0;
  useEffect(() => {
    let stopped = false;
    const loop = async () => {
      await refresh();
      if (alive && !stopped) timer.current = window.setTimeout(loop, moving ? 250 : 1000);
    };
    loop();
    return () => { stopped = true; clearTimeout(timer.current); };
  }, [alive, moving, refresh]);

  const act = useCallback(async (data: Record<string, unknown>) => {
    try { return await ask(data); } finally { await refresh(); }
  }, [refresh]);
  return {state, act, refresh};
}

export function human(size: number) {
  for (const unit of ["B", "KB", "MB", "GB"]) {
    if (size < 1024 || unit === "GB") return unit === "B" ? `${size} B` : `${size.toFixed(size < 100 ? 1 : 0)} ${unit}`;
    size /= 1024;
  }
  return "";
}
export const files = (n: number) => `${n.toLocaleString()} file${n === 1 ? "" : "s"}`;
