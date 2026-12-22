import {Say, useCast} from "../stage/cast";
import {ball, dots, eyeBack, eyeFront} from "../stage/kit";
import type {Eye as Look} from "../stage/kit";
import {Still} from "../ui/Still";

export function Eye() {
  const cast = useCast();
  return (
    <section className="scene eye">
      <Still draw={(ctx, w, h) => {
        const c = {x: w / 2, y: h * .55}, half = w * .46, eye: Look = {...c, w: half, open: 1, iris: c, R: half * .465, r: half * .18, grown: 1, lash: 1, t: 0};
        eyeBack(ctx, eye); dots(ctx, "iris", "iris", 0, 0, {...c, u: half * .54}, {light: true}); ball(ctx, c.x, c.y, eye.r); eyeFront(ctx, eye, 1, "#8fa39c");
      }}/>
      <h2 aria-label="Look inside">
        <Say as="span" cue={[1.32, 1.6, 2.36, 2.56]}>Look</Say><span className="gap" ref={cast?.as("eye")}> </span><Say as="span" cue={[1.58, 1.86, 2.36, 2.56]}>inside</Say>
      </h2>
      <Say as="p" cue={[1.75, 2.1, 2.36, 2.56]}>One command opens a file, or a whole folder, in your browser.</Say>
      <div className="inside"><Say cue={[3.3, 3.62, 3.98, 4.16]}>Any kind of file</Say></div>
    </section>
  );
}
