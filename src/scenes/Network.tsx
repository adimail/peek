import {Say, useCast} from "../stage/cast";

export function Network() {
  const cast = useCast();
  return (
    <section className="scene network">
      <div className="net" ref={cast?.as("net")}/>
      <Say cue={[20, 20.34, 21.06, 21.22]}>It never leaves your network</Say>
      <Say as="p" cue={[20.14, 20.6, 21.06, 21.22]}>Previews are only for your own computer. Sharing starts when you press Share, covers what you picked, and ends when you say so.</Say>
    </section>
  );
}
