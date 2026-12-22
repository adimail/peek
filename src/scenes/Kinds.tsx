import {Say, useCast} from "../stage/cast";
import {dots} from "../stage/kit";
import {KINDS, KINDS_FROM} from "../stage/timeline";
import {Still} from "../ui/Still";

/** The dots become one kind of file after another. */
export function Kinds() {
  const cast = useCast();
  return (
    <section className="scene kinds">
      <div className="figure" ref={cast?.as("figure")}/>
      {KINDS.map(({shape, name, about}, i) => {
        const at = KINDS_FROM + i, end = i === KINDS.length - 1 ? .12 : 0;
        return (
          <div className="kind" key={shape}>
            <Still draw={(ctx, w, h) => dots(ctx, shape, shape, 0, 2, {x: w / 2, y: h / 2, u: w * .46})}/>
            <Say cue={[at - .04, at + .22, at + .7 - end, at + .86 - end]}>{name}</Say>
            <Say as="p" cue={[at + .04, at + .34, at + .7 - end, at + .86 - end]}>{about}</Say>
          </div>
        );
      })}
    </section>
  );
}
