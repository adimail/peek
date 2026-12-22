import type {Shape} from "./kit";

/** When each scene begins, in steps of the scroll. A step is most of a screen. */
export const DIVE = 2.55, KINDS_FROM = 4.95, LENS = 9.66, FOLDER = 10.4, ROAD = 14.16, SHARE = 16.36, NETWORK = 19.46, LENGTH = 21.66;

export const KINDS: {shape: Shape; name: string; about: string}[] = [
  {shape: "text", name: "Markdown", about: "Diagrams, alerts and task lists. Copy any block, table or section with a click."},
  {shape: "code", name: "Code and logs", about: "Highlighted, with line numbers. The biggest files stream in as you scroll."},
  {shape: "table", name: "Tables", about: "CSV, TSV and Excel, as tables you can read."},
  {shape: "wave", name: "Sound and video", about: "A full player, right in the page."},
  {shape: "globe", name: "3D models", about: "STL, OBJ, GLB, glTF, PLY and 3MF, ready to turn around."},
];

/** What flies past on the way in. */
export const ENDINGS = [".md", ".py", ".csv", ".stl", ".wav", ".json", ".pdf", ".log", ".glb", ".ipynb", ".mp4", ".xlsx", ".html", ".png", ".tsv", ".docx", ".zip", ".obj", ".ts", ".ttf"];

export type Stop = "shell" | "table" | "sound" | "before" | "readme" | "dark";
/** When the ball reaches each file in the window, from FOLDER on. */
export const STOPS: [number, Stop][] = [[0, "shell"], [.6, "table"], [1.2, "sound"], [1.8, "before"], [2.4, "readme"], [3.04, "dark"]];
/** How far down the window each file's row is. */
export const ROWS: Record<Exclude<Stop, "dark">, number> = {shell: .3092, table: .2303, sound: .5066, before: .625, readme: .625};
