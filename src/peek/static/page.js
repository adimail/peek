(() => {
const {rel, version, api, view = "preview"} = document.currentScript.dataset;
if (window.parent !== window) {
  parent.postMessage({peek: rel, view}, "*");
  addEventListener("keydown", e => {
    if ((e.ctrlKey || e.metaKey) && e.key === "b") {
      e.preventDefault();
      parent.postMessage({peekKey: "b"}, "*");
    }
  });
}
// The sandbox has no storage, so the tree view holds the scroll position across reloads.
addEventListener("message", async e => {
  if (e.source !== parent || typeof e.data?.peekScroll !== "number") return;
  await drawn;
  scrollTo(0, e.data.peekScroll);
});
let drawn = Promise.resolve();
if (window.mermaid) {
  mermaid.initialize({startOnLoad: false, securityLevel: "strict",
    theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default"});
  drawn = mermaid.run().catch(() => {});
}
setInterval(async () => {
  try {
    const r = await fetch(api);
    if (!r.ok || await r.text() !== version) {
      if (window.parent !== window) parent.postMessage({peekReload: rel, y: scrollY}, "*");
      location.reload();
    }
  } catch {}
}, 700);
})();
