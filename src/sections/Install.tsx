import {useGSAP} from "@gsap/react";
import gsap from "gsap";
import {ScrollTrigger} from "gsap/ScrollTrigger";
import {SplitText} from "gsap/SplitText";
import {useRef} from "react";
import {useCast} from "../stage/cast";
import {Command, INSTALL} from "../ui/Command";

gsap.registerPlugin(useGSAP, ScrollTrigger, SplitText);

const COMMANDS = [
  ["peek .", "Open a folder"], ["peek notes.md", "Open one file"], ["peek -c .", "See your uncommitted git changes"],
  ["peek share photos", "Get a QR code and a link, without leaving the terminal"], ["peek get LINK", "Download what someone else is sharing"]];

export function Install() {
  const cast = useCast(), section = useRef<HTMLElement>(null);
  useGSAP(() => {
    if (!cast) return;
    const {chars} = SplitText.create(".prompt span:first-child", {type: "chars", aria: "none"}), when = (trigger: string, start: string) => ({trigger, start, toggleActions: "play none none reverse"});
    gsap.from(chars, {yPercent: 60, rotationX: -90, opacity: 0, transformOrigin: "50% 100% -30px", transformPerspective: 900, duration: .9, ease: "expo.out", stagger: .07, scrollTrigger: when(".prompt", "top 88%")});
    gsap.from(".command", {y: 30, opacity: 0, duration: .8, ease: "power3.out", scrollTrigger: when(".command", "top 92%")});
    const rows = gsap.timeline({scrollTrigger: when("dl", "top 90%")});
    rows.from("dl div", {"--drawn": 0, duration: 1.1, ease: "expo.inOut", stagger: .08}).from("dt, dd", {y: 16, opacity: 0, duration: .7, ease: "power3.out", stagger: .045}, .3);
  }, {scope: section, dependencies: [cast]});
  return (
    <section className="install" id="install" ref={section}>
      <h2 className="prompt" aria-label="Install peek"><span aria-hidden="true">peek&nbsp;</span><span className="dot" ref={cast?.as("last")} aria-hidden="true"/></h2>
      <Command text={INSTALL}/>
      <dl>{COMMANDS.map(([command, does]) => <div key={command}><dt>{command}</dt><dd>{does}</dd></div>)}</dl>
    </section>
  );
}
