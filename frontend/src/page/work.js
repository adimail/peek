// Starts background workers. A page in the preview has no origin of its own, so the
// browser will not start one from an address, only from code the page already holds.
const here = import.meta.url;
export const asset = name => new URL(name, here).href;

export async function work(name, job, say = () => {}) {
  const code = await (await fetch(asset(name + ".worker.js"))).text();
  const url = URL.createObjectURL(new Blob([code], {type: "text/javascript"}));
  const worker = new Worker(url);
  let last = 0;
  const waiting = new Map();
  worker.onmessage = ({data}) => {
    if (data.note) return say(data.note);
    const ask = waiting.get(data.id) ?? waiting.values().next().value;
    if (!ask) return;
    waiting.delete(data.id);
    if (data.error) ask.no(new Error(data.error)); else ask.yes(data.result);
  };
  const broken = e => { for (const {no} of waiting.values()) no(new Error(e.message || "the decoder stopped")); waiting.clear(); };
  worker.onerror = broken;
  const run = message => new Promise((yes, no) => { waiting.set(++last, {yes, no}); worker.postMessage({...message, id: last}); });
  try { return {result: await run(job), run, stop: () => { worker.terminate(); URL.revokeObjectURL(url); }}; }
  catch (e) { worker.terminate(); throw e; }
}
