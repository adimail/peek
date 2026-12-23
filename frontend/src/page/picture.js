// Pictures that this browser cannot read itself. Safari knows many of them, Chrome few,
// so the browser always gets to try first.
import {asset, work} from "./work.js";

const stage = document.querySelector(".stage.image"), {src, ext, name} = stage.dataset, img = stage.querySelector("img");
const note = stage.querySelector(".loader span"), say = text => { note.textContent = text; };
const urls = {heif: asset("libheif.wasm"), jp2: asset("openjpegwasm_decode.wasm"), jxl: asset("jxl_dec.wasm")};

async function decode() {
  const {result, run} = await work("picture", {src, ext, urls}, say);
  const canvas = document.createElement("canvas");
  const show = ({width, height, bitmap, note, page, pages}) => {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";
    canvas.getContext("bitmaprenderer").transferFromImageBitmap(bitmap);
    stage.dispatchEvent(new CustomEvent("picture", {detail: {canvas, width, height, note: [pages > 1 ? `Page ${page + 1} of ${pages}` : "", note].filter(Boolean).join(" · ")}}));
  };
  show(result);
  if (result.pages < 2) return;
  let page = 0, busy = false;
  const go = async by => {
    if (busy || !(page + by in Array(result.pages).fill(0))) return;
    busy = true;
    try { show(await run({page: page += by})); } catch (e) { say(e.message); } finally { busy = false; }
  };
  for (const [text, by, title] of [["›", 1, "Next page"], ["‹", -1, "Previous page"]]) {
    const b = Object.assign(document.createElement("button"), {textContent: text, title, onclick: () => go(by)});
    b.ariaLabel = title;
    stage.querySelector(".tools").prepend(b);
  }
  addEventListener("keydown", e => { if (!e.metaKey && !e.ctrlKey && !e.altKey) { if (e.key === "ArrowRight") go(1); if (e.key === "ArrowLeft") go(-1); } });
}
const start = () => decode().catch(e => {
  stage.querySelector(".loader").classList.add("failed");
  say(`Could not open ${name}: ${e.message}`);
});
if (img.complete && !img.naturalWidth) start(); else img.addEventListener("error", start);
