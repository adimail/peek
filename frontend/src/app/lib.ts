import type {Look} from "../shared/messages";

export interface Prefs extends Look { width: number; closed: boolean }
export interface Config {
  base: string;    // "/<token>/"
  folder: string;  // "" or "sub/folder/", when the app was opened on a subfolder
  title: string;
  start: string;
  changes: boolean;
  prefs: Prefs;
  key: string;     // our own pages know it too
}
export type View = "preview" | "diff";
/** What the preview shows. rel is relative to the served folder; "" is the folder itself. */
export interface Place { rel: string; view: View; hash?: string }

export type Node = string | [name: string, children: Node[] | null];
export interface TreeData { digest: string; tree?: Node[]; changes?: [string, string][] | null }
export interface Row { path: string; name: string; depth: number; folder: boolean; open: boolean; link: boolean }

export const config: Config = JSON.parse(document.getElementById("root")!.dataset.config!);
export const api = config.base + "~peek/";
export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

// On Linux a name can hold bytes that are not text. Python hands them over as \udc80 to \udcff.
const encode = (s: string) => Array.from(s, c => /^[\udc80-\udcff]$/.test(c) ? "%" + (c.charCodeAt(0) & 255).toString(16)
  : /^[\ud800-\udfff]$/.test(c) ? "?" : encodeURIComponent(c)).join("");
export const fileUrl = (rel: string) => config.base + rel.split("/").map(encode).join("/");
export const placeUrl = ({rel, view, hash = ""}: Place) =>
  view === "diff" ? `${api}diff?path=${encode(rel)}` : fileUrl(rel) + hash;
export const pathParam = encode;

export const samePlace = (a: Place, b: Place) => a.rel === b.rel && a.view === b.view;
export const placeHash = ({rel, view}: Place) =>
  rel || view === "diff" ? "#" + encode((view === "diff" ? "diff:" : "") + rel) : "";
export function placeFromHash(hash: string): Place | null {
  let text = "";
  try { text = decodeURIComponent(hash.slice(1)); } catch {}
  if (!text) return null;
  return text.startsWith("diff:") ? {rel: text.slice(5), view: "diff"} : {rel: text, view: "preview"};
}

export function savePrefs(prefs: Prefs) {
  fetch(api + "prefs", {method: "POST", body: JSON.stringify(prefs)}).catch(() => {});
}

/** The rows to show: children of open folders, or everything matching a filter. */
export function flatten(nodes: Node[], open: Set<string>, filter: string): Row[] {
  const rows: Row[] = [], q = filter.toLowerCase();
  const walk = (list: Node[], parent: string, depth: number): boolean => {
    let any = false;
    for (const node of list) {
      const folder = typeof node !== "string";
      const name = folder ? node[0] : node, path = parent + name;
      if (!folder || !node[1]) {
        if (q && !name.toLowerCase().includes(q)) continue;
        rows.push({path: folder ? path + "/" : path, name, depth, folder: false, open: false, link: folder});
        any = true;
        continue;
      }
      const isOpen = q !== "" || open.has(path), at = rows.length;
      rows.push({path, name, depth, folder: true, open: isOpen, link: false});
      if (isOpen && !walk(node[1], path + "/", depth + 1) && q) rows.length = at;
      else any = true;
    }
    return any;
  };
  walk(nodes, config.folder, 0);
  return rows;
}

export function listFiles(nodes: Node[]) {
  const files: string[] = [];
  const walk = (list: Node[], parent: string) => {
    for (const node of list) {
      if (typeof node === "string") files.push(parent + node);
      else if (node[1]) walk(node[1], parent + node[0] + "/");
    }
  };
  walk(nodes, config.folder);
  return files;
}

export function listFolders(nodes: Node[], parent = config.folder): string[] {
  return nodes.flatMap(node => typeof node === "string" || !node[1] ? []
    : [parent + node[0], ...listFolders(node[1], parent + node[0] + "/")]);
}

export const parents = (path: string) => {
  const parts = path.replace(/\/$/, "").split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
};

/** Letters in order; better when they start words, run together, or sit in the file name. */
export function fuzzy(query: string, path: string): {score: number; hits: number[]} | null {
  const text = path.toLowerCase(), slash = path.lastIndexOf("/");
  const exact = text.lastIndexOf(query);
  if (exact >= 0) {
    const start = exact === 0 || /[/._\- ]/.test(path[exact - 1]);
    return {score: 100 + (exact > slash ? 60 : 0) + (start ? 30 : 0) - path.length * .1,
      hits: Array.from(query, (_, i) => exact + i)};
  }
  const hits: number[] = [];
  let score = 0, at = text.length;
  for (let i = query.length - 1; i >= 0; i--) { // from the end, which favours the name
    const found = text.lastIndexOf(query[i], at - 1);
    if (found < 0) return null;
    if (found === at - 1 && hits.length) score += 6;
    if (found > slash) score += 3;
    if (found === 0 || /[/._\- ]/.test(path[found - 1])) score += 5;
    hits.unshift(found);
    at = found;
  }
  return {score: score - path.length * .1, hits};
}

export async function copyText(text: string | Promise<string>) {
  // Handing the clipboard a promise keeps the click's permission alive in Safari.
  if (typeof text !== "string" && "ClipboardItem" in window) {
    const blob = text.then(t => new Blob([t], {type: "text/plain"}));
    await navigator.clipboard.write([new ClipboardItem({"text/plain": blob})]);
  } else await navigator.clipboard.writeText(await text);
}
