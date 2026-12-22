import {useCast} from "../stage/cast";
import {Command, INSTALL} from "../ui/Command";

export function Hero() {
  const cast = useCast();
  return (
    <section className="scene hero" ref={cast?.as("hero")}>
      <h1 aria-label="peek"><span aria-hidden="true">{[..."peek"].map((letter, i) => <i key={i}><b>{letter}</b></i>)}</span><span className="dot" ref={cast?.as("dot")} aria-hidden="true"/></h1>
      <div className="extras">
        <p className="lead">Preview any file from your terminal</p>
        <Command text={INSTALL}/>
      </div>
    </section>
  );
}
