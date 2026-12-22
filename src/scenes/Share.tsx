import phone from "../assets/phone.webp";
import {Say, useCast} from "../stage/cast";
import {dots} from "../stage/kit";
import {Still} from "../ui/Still";

export function Share() {
  const cast = useCast();
  return (
    <section className="scene share">
      <div className="now"><Say cue={[16.42, 16.64, 16.82, 16.96]}>Now share it</Say></div>
      <div className="pair">
        <div className="side">
          <div className="code" ref={cast?.as("code")} role="img" aria-label="QR code that opens this page">
            <Still draw={(ctx, w, h) => dots(ctx, "code2d", "code2d", 1, 0, {x: w / 2, y: h / 2, u: w * .84}, {square: 1})}/>
          </div>
          <Say cue={[17.62, 17.8, 19.36, 19.5]}>Scan it</Say>
          <Say as="p" cue={[17.7, 17.96, 19.36, 19.5]}>This one is real. It opens this page.</Say>
        </div>
        <div className="side">
          <div className="phone" ref={cast?.as("phone")}><img src={phone} width={780} height={1600} decoding="async" alt="The README, open on a phone, with a download button"/></div>
          <Say cue={[18.4, 18.64, 19.36, 19.5]}>It is on your phone</Say>
          <Say as="p" cue={[18.48, 18.8, 19.36, 19.5]}>Folders download as one zip.</Say>
        </div>
      </div>
    </section>
  );
}
