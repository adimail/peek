import {Say, useCast} from "../stage/cast";

/** A file so long that you could drive along it. */
export function Long() {
  const cast = useCast();
  return (
    <section className="scene long">
      <Say cue={[14.46, 14.76, 15.8, 15.98]}>Big files open right away</Say>
      <Say as="p" cue={[14.56, 14.92, 15.8, 15.98]}>Anything over 2 MB streams in as you scroll.</Say>
      {cast && <p className="count" ref={cast.as("count")} aria-hidden="true"/>}
    </section>
  );
}
