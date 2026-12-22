import {Say, useCast} from "../stage/cast";

export function Network() {
  const cast = useCast();
  return (
    <section className="scene network">
      <div className="net" ref={cast?.as("net")}/>
      <Say cue={[17.8, 18.14, 18.86, 19.02]}>It never leaves your network</Say>
      <Say as="p" cue={[17.94, 18.4, 18.86, 19.02]}>Previews are only for your own computer. Sharing starts when you press Share, covers what you picked, and ends when you say so.</Say>
    </section>
  );
}
