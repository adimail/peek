// What the app and the pages in its preview say to each other. Pages are
// sandboxed, so messages are the only way, and the app trusts nothing in them.
export interface Look { theme: "system" | "light" | "dark"; font: "serif" | "sans" | "mono"; size: number; wide: boolean }

/** key shows that one of our own pages speaks, not an HTML file someone made. */
export type FromPage = {by?: string} & (
  | {peek: "ready"; rel: string; view: "preview" | "diff"; kind: string; size: string; edited: string}
  | {peek: "painted"}                  // its first picture is on the screen
  | {peek: "settled"}                  // the scroll position asked for is in place
  | {peek: "changed"; y: number}       // the file on disk is newer
  | {peek: "scroll"; y: number}
  | {peek: "open"; href: string}       // a link to another file was followed
  | {peek: "key"; key: string});

export type ToPage = {peekScroll: number} | {peekLook: Look};
