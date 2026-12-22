import {useGSAP} from "@gsap/react";
import gsap from "gsap";
import {ScrollTrigger} from "gsap/ScrollTrigger";
import {useRef, useState} from "react";
import {useCast} from "../stage/cast";

gsap.registerPlugin(useGSAP, ScrollTrigger);
const BASE = import.meta.env.BASE_URL;

export function Film() {
  const cast = useCast(), video = useRef<HTMLVideoElement>(null), section = useRef<HTMLElement>(null), [playing, setPlaying] = useState(false);
  const play = () => { setPlaying(true); video.current!.play().catch(() => setPlaying(false)); video.current!.focus(); };
  const ended = () => { setPlaying(false); video.current!.load(); }; // back to the first picture
  // The screen stands up as it comes in
  useGSAP(() => {
    if (cast) gsap.from(".screen", {rotationX: 46, scale: .66, transformPerspective: 1500, ease: "power1.out", scrollTrigger: {trigger: section.current, start: "top bottom", end: "center 56%", scrub: true}});
  }, {scope: section, dependencies: [cast]});
  return (
    <section className="film" id="film" ref={section}>
      <div className="screen" ref={cast?.as("screen")} data-playing={playing || undefined}>
        <video ref={video} src={BASE + "peek.mp4"} poster={BASE + "poster.jpg"} preload="none" playsInline controls={playing}
               width={1920} height={1080} onEnded={ended} aria-label="A 48 second film about peek"/>
        {!playing && (
          <button type="button" className="play" ref={cast?.as("play")} onClick={play} aria-label="Play the film, 48 seconds, with sound">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.500 5.500v13l10-6.500z" fill="#fff"/></svg>
          </button>)}
      </div>
    </section>
  );
}
