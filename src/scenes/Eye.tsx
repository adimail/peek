import {Say, useCast} from "../stage/cast";
import {ball, dots, lids, INK} from "../stage/kit";
import {Still} from "../ui/Still";

export function Eye() {
  const cast = useCast();
  return (
    <section className="scene eye">
      <Still draw={(ctx, w, h) => {
        dots(ctx, "iris", "iris", 0, 0, {x: w / 2, y: h / 2, u: h * .46});
        ball(ctx, w / 2, h / 2, h * .16);
        lids(ctx, w / 2, h / 2, w * .42, 1); ctx.strokeStyle = INK; ctx.lineWidth = 1.4; ctx.stroke();
      }}/>
      <h2 aria-label="Look inside">
        <Say as="span" cue={[1.32, 1.6, 2.36, 2.56]}>Look</Say><span className="gap" ref={cast?.as("eye")}> </span><Say as="span" cue={[1.58, 1.86, 2.36, 2.56]}>inside</Say>
      </h2>
      <Say as="p" cue={[1.75, 2.1, 2.36, 2.56]}>One command opens a file, or a whole folder, in your browser.</Say>
      <div className="inside"><Say cue={[3.3, 3.62, 3.98, 4.16]}>Any kind of file</Say></div>
    </section>
  );
}
