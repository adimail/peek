// Each file opens in a fresh frame behind the current one and fades in when it
// is ready, so there is never a blank page between two files.
import {forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState} from "react";
import type {FromPage, Look} from "../shared/messages";
import {config, placeUrl} from "./lib";
import type {Place} from "./lib";

interface Frame { id: number; place: Place; url: string; scroll: number; quiet: boolean }
export interface PageInfo { kind: string; size: string }
export interface PreviewHandle {
  show: (place: Place, options?: {scroll?: number; quiet?: boolean}) => void;
  look: (look: Look) => void;
}
interface Props {
  onPlace: (place: Place, info: PageInfo) => void; // a page announced itself
  onOpen: (place: Place) => void;                  // a link was followed
  onKey: (key: string) => void;
  onChanged: () => void;                           // the open file was saved
}

let count = 0;

export const Preview = forwardRef<PreviewHandle, Props>(function Preview({onPlace, onOpen, onKey, onChanged}, ref) {
  const [frames, setFrames] = useState<Frame[]>([]);
  const [live, setLive] = useState(0);
  const [slow, setSlow] = useState(false);
  const elements = useRef(new Map<number, HTMLIFrameElement>());
  const scrolls = useRef(new Map<string, number>());
  const look = useRef<Look>(config.prefs);
  const state = useRef({frames, live});
  state.current = {frames, live};
  const newest = frames.at(-1);
  const waiting = !!newest && newest.id !== live;

  const reveal = useCallback((id: number) => {
    const {frames, live} = state.current;
    if (id === live || frames.at(-1)?.id !== id) return;
    state.current.live = id;
    setLive(id);
    setTimeout(() => setFrames(old => old.filter(f => f.id >= id)), 260);
  }, []);

  const show = useCallback<PreviewHandle["show"]>((place, {scroll, quiet = false} = {}) => {
    const y = scroll ?? (place.hash ? 0 : scrolls.current.get(placeUrl(place)) ?? 0);
    const frame = {id: ++count, place, url: placeUrl(place), scroll: y, quiet};
    // Keep the visible frame, drop any that was still loading.
    setFrames(old => [...old.filter(f => f.id === state.current.live), frame]);
  }, []);

  useImperativeHandle(ref, () => ({
    show,
    look: next => {
      look.current = next;
      elements.current.forEach(el => el.contentWindow?.postMessage({peekLook: next}, "*"));
    },
  }), [show]);

  useEffect(() => {
    if (!waiting) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), live ? 350 : 60);
    return () => clearTimeout(timer);
  }, [waiting, newest?.id, live]);

  useEffect(() => {
    const listen = (e: MessageEvent<FromPage>) => {
      // Pages here are sandboxed, or ours. A frame that has gone to another site has no say.
      if (e.origin !== "null" && e.origin !== location.origin) return;
      const id = [...elements.current].find(([, el]) => el.contentWindow === e.source)?.[0];
      const {frames, live} = state.current;
      const frame = frames.find(f => f.id === id), message = e.data;
      if (!frame || !message || typeof message.peek !== "string") return;
      // An HTML file in the preview can send anything it likes, so it gets to do little.
      const ours = message.by === config.key;
      if (message.peek === "ready" && typeof message.rel === "string") {
        if (!ours && !/\.html?$/i.test(message.rel)) return;
        const place: Place = {rel: message.rel, view: message.view === "diff" ? "diff" : "preview"};
        if (frame.id !== live && frame.id !== frames.at(-1)!.id) return;
        // Another tab may have changed the saved look since this app started.
        (e.source as Window).postMessage({peekLook: look.current}, "*");
        frame.place = place; // links inside HTML files navigate the frame itself
        onPlace(place, {kind: String(message.kind), size: String(message.size)});
        if (frame.id === live) return;
        if (!frame.scroll) return reveal(frame.id);
        (e.source as Window).postMessage({peekScroll: frame.scroll}, "*");
        setTimeout(() => reveal(frame.id), 1200); // never wait for long
      } else if (message.peek === "settled") reveal(frame.id);
      else if (frame.id !== live) return;
      else if (message.peek === "scroll") scrolls.current.set(placeUrl({...frame.place, hash: ""}), Number(message.y) || 0);
      else if (message.peek === "changed") { onChanged(); show({...frame.place, hash: ""}, {scroll: Number(message.y) || 0, quiet: true}); }
      else if (message.peek === "key") { if (ours || message.key === "b" || message.key === "k") onKey(message.key); }
      else if (message.peek === "open") {
        let url: URL;
        try { url = new URL(String(message.href)); } catch { return; }
        if (url.origin !== location.origin || !url.pathname.startsWith(config.base)) return;
        try {
          const rel = decodeURIComponent(url.pathname.slice(config.base.length));
          if (!rel.startsWith("~peek/")) onOpen({rel, view: "preview", hash: url.hash});
        } catch {}
      }
    };
    addEventListener("message", listen);
    return () => removeEventListener("message", listen);
  }, [onPlace, onOpen, onKey, onChanged, reveal, show]);

  const name = newest?.place.rel.split("/").filter(Boolean).pop();
  return (
    <div className="preview">
      {frames.map(frame => (
        <iframe key={frame.id} src={frame.url} title={frame.place.rel || config.title}
                allow="fullscreen *; picture-in-picture *; clipboard-write *"
                ref={el => { if (el) elements.current.set(frame.id, el); else elements.current.delete(frame.id); }}
                className={(frame.id <= live ? "live" : "") + (frame.quiet ? " quiet" : "")}
                // Pages of ours announce themselves sooner; this is for PDFs and the like.
                onLoad={() => setTimeout(() => reveal(frame.id), frame.scroll ? 1200 : 30)}/>
      ))}
      <div className={"progress" + (waiting && !newest.quiet ? " on" : "")}/>
      <div className={"waiting" + (slow && !newest?.quiet ? " on" : "")} aria-hidden={!slow}>
        <div className="bones">
          <div className="bone title"/><div className="bone"/><div className="bone"/><div className="bone short"/>
          <div className="bone block"/><div className="bone"/><div className="bone short"/>
          <p role="status">{slow && name ? `Opening ${name}` : ""}</p>
        </div>
      </div>
    </div>
  );
});
