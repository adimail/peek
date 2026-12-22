import {createContext, useContext, useEffect, useRef} from "react";
import type {RefCallback} from "react";

/** Every element that the moving drawing needs to find, by name. */
export type Role = "over" | "under" | "space" | "top" | "shot" | "stage" | "ground" | "hero" | "count" | "screen"
  | "dot" | "eye" | "figure" | "window" | "code" | "phone" | "net" | "play" | "last";
/** When words come in (from, to) and go (from, to), in steps of the scroll. */
export type Cue = [number, number, number, number];
export interface Line { el: HTMLElement; words: HTMLElement; cue: Cue; big: boolean }

export class Cast {
  roles = new Map<Role, HTMLElement>();
  lines = new Set<Line>();
  private refs = new Map<Role, RefCallback<HTMLElement>>();

  /** A ref that puts an element in a role. */
  as(role: Role): RefCallback<HTMLElement> {
    let ref = this.refs.get(role);
    if (!ref) {
      ref = el => { if (el) this.roles.set(role, el); else this.roles.delete(role); };
      this.refs.set(role, ref);
    }
    return ref;
  }
}

const Context = createContext<Cast | null>(null);
/** The cast, or null in the version that does not move. */
export const CastProvider = Context.Provider;
export const useCast = () => useContext(Context);

/** Words whose letters come in one after another, drawing closer together as they do. */
export function Say({cue, as: Tag = "h2", children: text}: {cue: Cue; as?: "h2" | "p" | "span"; children: string}) {
  const cast = useCast(), ref = useRef<HTMLElement>(null);
  const key = cue.join();
  useEffect(() => {
    if (!cast) return;
    const el = ref.current!, line = {el, words: el.querySelector<HTMLElement>("[aria-hidden]")!, cue, big: Tag !== "p"};
    cast.lines.add(line);
    return () => { cast.lines.delete(line); };
  }, [cast, key, text, Tag]);
  if (!cast) return <Tag>{text}</Tag>;
  return (
    <Tag ref={ref as never} className="say">
      <span className="spoken">{text}</span>
      <span aria-hidden="true">{text}</span>
    </Tag>
  );
}
