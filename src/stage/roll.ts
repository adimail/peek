/* The long shot. GSAP keeps the time, tied to the scroll by ScrollTrigger and smoothed by Lenis, and moves everything that is
   part of the page. Three.js has the depth (space.ts). The canvas on top has the ball, and the lines that go with it. */
import gsap from "gsap";
import {ScrollTrigger} from "gsap/ScrollTrigger";
import {SplitText} from "gsap/SplitText";
import Lenis from "lenis";
import type {Cast, Role} from "./cast";
import {BLUE, GREEN, INK, SLATE, TAU, aperture, back, ball, bands, circle, clamp, dial, drop, eyeBack, eyeFront, hold, into, io, lidEdges, lids, mix, out, part, ring, road, shadow, smooth, swarm, trail} from "./kit";
import type {Eye, Point} from "./kit";
import {Space} from "./space";
import type {Pose, Seen} from "./space";
import {DIVE, FOLDER, KINDS, KINDS_FROM, LENGTH, LENS, NETWORK, ROAD, ROWS, SHARE, STOPS} from "./timeline";
import type {Stop} from "./timeline";

gsap.registerPlugin(ScrollTrigger, SplitText);

const PLACES = ["dot", "eye", "figure", "window", "code", "phone", "net", "play", "last"] as const satisfies Role[];
type Place = typeof PLACES[number];
/** Where an element is: its middle, its size and its corner. */
interface Spot extends Point { w: number; h: number; left: number; top: number }

/** Runs the whole shot until the returned function is called. */
export function roll(cast: Cast) {
  const el = (role: Role) => cast.roles.get(role)!;
  const over = el("over") as HTMLCanvasElement, under = el("under") as HTMLCanvasElement, ctx = over.getContext("2d")!, low = under.getContext("2d")!;
  const shot = el("shot"), stage = el("stage"), top = el("top"), hero = el("hero"), windowEl = el("window"), phoneEl = el("phone"), screen = el("screen"), spaceEl = el("space");
  const screens = [...windowEl.querySelectorAll("img")], page = phoneEl.querySelector("img")!, play = () => cast.roles.get("play");
  const space = new Space(spaceEl), lenis = new Lenis({lerp: .1, anchors: true});
  let W = 1, H = 1, film = 0, tall = false, stopped = false, now = 0, u = 0, rush = 0, shotLine: gsap.core.Timeline;
  const at = {} as Record<Place, Spot>, panel = {rx: 0, ry: 0, y: 0, s: 1}, TILT = 1300;

  function measure() {
    W = document.documentElement.clientWidth; H = stage.clientHeight; tall = matchMedia("(max-width:760px),(max-aspect-ratio:1/1)").matches;
    const k = Math.min(devicePixelRatio || 1, 2, 3200 / W);
    for (const [c, context, height] of [[over, ctx, innerHeight], [under, low, H]] as const) {
      c.width = Math.round(W * k); c.height = Math.round(height * k); c.style.height = height + "px"; context.setTransform(k, 0, 0, k, 0, 0);
    }
    space.resize(W, H); film = shot.offsetHeight - H;
    const base = stage.getBoundingClientRect();
    for (const name of PLACES) {
      const host = cast.roles.get(name);
      if (!host) continue; // the play button is gone while the film plays
      const r = host.getBoundingClientRect(), own = stage.contains(host) ? base.top : -scrollY; // on the stage, or on the page
      at[name] = {x: r.left + r.width / 2, y: r.top - own + r.height / 2, w: host.offsetWidth || r.width, h: host.offsetHeight || r.height, left: r.left, top: r.top - own};
    }
  }

  /* What moves in the page itself, all on one timeline as long as the scroll. */
  function direct(first: boolean) {
    const tl = shotLine = gsap.timeline({defaults: {ease: "none"}, scrollTrigger: {trigger: shot, start: "top top", end: "bottom bottom", scrub: true}});
    tl.set({}, {}, LENGTH);

    // The words: letters come in from the left one after another, and draw together as they do
    for (const {el: line, words, cue: [a, b, c, d], big} of cast.lines) {
      const split = SplitText.create(words, {type: big ? "words,chars" : "words", aria: "none"}), bits = big ? split.chars : split.words, mid = words.getBoundingClientRect(), n = bits.length;
      const from = bits.map(bit => { const r = bit.getBoundingClientRect(); return (r.left + r.width / 2 - mid.left - mid.width / 2) * (big ? .5 : .1); });
      gsap.set(line, {opacity: 1});
      const each = (b - a) * .55, gone = (d - c) * .5;
      tl.fromTo(bits, {opacity: 0, x: i => from[i], y: big ? 0 : 14}, {opacity: 1, x: 0, y: 0, duration: each, ease: "power3.out", stagger: (b - a - each) / Math.max(n - 1, 1), immediateRender: true}, a)
        .to(bits, {opacity: 0, y: big ? -26 : -12, duration: gone, ease: "power2.in", stagger: (d - c - gone) / Math.max(n - 1, 1)}, c);
    }

    // The title comes apart, and its letters fly past you
    const letters = gsap.utils.toArray<HTMLElement>("i", hero), inner = gsap.utils.toArray<HTMLElement>("b", hero), extras = hero.querySelector(".extras")!;
    tl.to(letters, {x: i => (i - 1.5) * W * .5, y: i => (i % 2 ? -1 : 1) * H * .34, z: i => 620 + i % 3 * 110, rotationX: i => (i % 2 ? 70 : -60), rotationY: i => (i - 1.5) * 44, rotationZ: i => (i - 1.5) * 16, duration: .72, ease: "power2.in", stagger: .03}, .1)
      .to(letters, {opacity: 0, duration: .24, stagger: .03}, .54)
      .to(extras, {opacity: 0, y: -40, duration: .3, ease: "power1.in"}, .06)
      .set(hero, {pointerEvents: "none", visibility: "hidden"}, .92);
    if (first) gsap.timeline()
      .from(inner, {yPercent: 70, rotationX: -88, opacity: 0, transformOrigin: "50% 100% -40px", duration: 1.15, ease: "expo.out", stagger: .085}, .15)
      .from([...extras.children], {y: 26, opacity: 0, duration: .9, ease: "power3.out", stagger: .13}, 1.35)
      .from([...top.children], {y: -18, opacity: 0, duration: .8, ease: "power3.out", stagger: .1}, 1.5);
    gsap.set(hero, {opacity: 1});

    // The window swings up behind the lens, then leans towards wherever the ball goes; each file opens from where it lands
    const box = at.window, F = FOLDER, across = Math.hypot(box.w, box.h);
    Object.assign(panel, {rx: 52, ry: -10, y: .16, s: .74});
    tl.set(windowEl, {opacity: 1}, LENS + .3).to(panel, {rx: 0, ry: 0, y: 0, s: 1, duration: .5, ease: "power2.out"}, LENS + .3);
    for (const [when, rx, ry, s] of [[.1, 5, -15, .97], [.68, -5, 13, 1], [1.28, 7, -14, .97], [1.88, 4, 11, 1.02], [2.5, -4, -8, .99], [3.08, 0, 0, 1]]) tl.to(panel, {rx, ry, s, duration: .46, ease: "sine.inOut"}, F + when);
    STOPS.forEach(([when, name], i) => {
      const spot = name === "readme" ? {x: .3 * box.w, y: .27 * box.h} : {x: stand(name).x - box.left, y: stand(name).y - box.top};
      if (i) tl.fromTo(screens[i], {clipPath: `circle(0px at ${spot.x}px ${spot.y}px)`}, {clipPath: `circle(${across * 1.05}px at ${spot.x}px ${spot.y}px)`, duration: .36, ease: "power2.inOut", immediateRender: false}, F + when);
    });
    tl.fromTo(windowEl, {clipPath: `circle(${across * .56}px at ${box.w / 2}px ${box.h / 2}px)`}, {clipPath: `circle(${ballSize() * .9}px at ${W / 2 - box.left}px ${H / 2 - box.top}px)`, duration: .36, ease: "power3.inOut", immediateRender: false}, F + 3.4)
      .set(windowEl, {opacity: 0}, F + 3.76);

    tl.fromTo(el("count"), {opacity: 0}, {opacity: 1, duration: .14}, ROAD + .4).to(el("count"), {opacity: 0, duration: .16}, ROAD + 1.64);

    // The phone turns round to face you, and the page opens on it
    tl.fromTo(phoneEl, {rotationY: -115, rotationZ: 9, y: H * .2, scale: .8, transformPerspective: 1100}, {rotationY: 0, rotationZ: 0, y: 0, scale: 1, duration: .62, ease: "power3.out", immediateRender: false}, SHARE + .52)
      .fromTo(phoneEl, {opacity: 0}, {opacity: 1, duration: .16, immediateRender: false}, SHARE + .52)
      .fromTo(page, {clipPath: "circle(0px at 50% 50%)"}, {clipPath: `circle(${at.phone.h * .62}px at 50% 50%)`, duration: .4, ease: "power2.inOut", immediateRender: false}, SHARE + 1.98)
      .set(phoneEl, {opacity: 0}, NETWORK + .62);
    tl.fromTo(el("ground"), {opacity: 0}, {opacity: 1, duration: .4, ease: "sine.inOut"}, .6).set(el("ground"), {opacity: 0}, DIVE + .7);
  }

  /* The pointer, for the eye and for a little parallax */
  const aim = {x: 0, y: 0, tx: 0, ty: 0, seen: -99};
  const follow = (e: PointerEvent) => { if (e.pointerType !== "touch") { aim.tx = clamp(e.clientX / W * 2 - 1, -1, 1); aim.ty = clamp(e.clientY / H * 2 - 1, -1, 1); aim.seen = now; } };

  const between = (a: Point, b: Point, k: number, rise = 0): Point => ({x: mix(a.x, b.x, k), y: mix(a.y, b.y, k) - Math.sin(k * Math.PI) * rise});
  const line = (a: Point, b: Point, alpha: number, width = 1.2) => { ctx.globalAlpha = alpha; ctx.strokeStyle = INK; ctx.lineWidth = width; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.globalAlpha = 1; };
  const middle = () => ({x: W / 2, y: H / 2});

  /* 1. peek and its dot, inside two orbits */
  function start(t: number) {
    if (u > 1.1) return;
    const d = at.dot, r = d.w / 2, drop = t - .75, shown = out(part(t, .5, 2.4)), away = into(part(u, .1, .85)), big = Math.max(8, r * .5);
    swarm(ctx, low, W, H, t, part(u, .12, .98), {x: at.eye.x, y: at.eye.y}, {born: part(t, .5, 2.2), aim});
    // Behind the letters on the way out, in front of them on the way back
    if (away < 1) for (const [tone, size, wide, tilt, lean, speed, from] of [[BLUE, 1, .41, .3, -.16, .52, 2.5], [GREEN, .5, .5, -.42, .12, -.34, .4], [BLUE, .34, .3, .72, .3, .8, 4]] as const) {
      const pose: Pose = {x: W / 2, y: H * (tall ? .4 : .385), u: W * (tall ? wide * 1.08 : wide) * (1 + away * 2.2), rx: tilt + aim.y * .12, rz: lean + aim.x * .05, ry: aim.x * .12};
      const spot = (a: number) => space.see(pose, Math.cos(a), 0, Math.sin(a) * .8), a = from + t * speed + u * 3, alpha = 1 - smooth(part(away, .3, 1));
      for (let i = 0, last = spot(from); i < 120 * shown; i++) {
        const next = spot(from + (i + 1) / 120 * TAU), c = next.z < 0 ? low : ctx;
        c.globalAlpha = (next.z < 0 ? .2 : .42) * alpha; c.strokeStyle = SLATE; c.lineWidth = 1.1; c.beginPath(); c.moveTo(last.x, last.y); c.lineTo(next.x, next.y); c.stroke(); last = next;
      }
      ctx.globalAlpha = low.globalAlpha = 1;
      const p = spot(a), c = p.z < 0 ? low : ctx;
      trail(c, s => { const q = spot(s); return [q.x, q.y]; }, a, .7 * Math.sign(speed), .6 * alpha * part(t, 1, 1.6), {width: 1.8 * size + .5, color: tone.side, steps: 28});
      ball(c, p.x, p.y, big * size * p.s * back(part(t, .9 + size * .3, 1.5 + size * .3)), tone, {alpha});
    }
    if (u > .3 || drop < 0) return;
    // The dot falls into place
    let h = 0, squash = 0;
    if (drop < .55) h = (1 - (drop / .55) ** 2) * (d.y + r * 2); else if (drop < .97) h = Math.sin((drop - .55) / .42 * Math.PI) * r * 2.6; else if (drop < 1.23) h = Math.sin((drop - .97) / .26 * Math.PI) * r * .7;
    for (const [when, k] of [[.55, 1], [.97, .45]]) { const w = (drop - when) / .1; if (w > -.4 && w < 1) squash += Math.sin(clamp((w + .4) / 1.4) * Math.PI) * .26 * k; }
    if (drop > .55 && drop < 2.2) { const w = (drop - .55) / 1.65; ring(ctx, d.x, d.y, r + out(w) * r * 7, .38 * (1 - w), {width: 1.4}); }
    if (u <= .12) ball(ctx, d.x, d.y - h + squash * r, r, GREEN, {stretch: squash});
  }

  /* 2. An eye, looking at you; then in through the pupil */
  let blinkAt = 3, eyeX = 0, eyeY = 0;
  function look(t: number) {
    if (u < .12 || u > DIVE + .6) return;
    const e = at.eye, w = e.w * .5, near = now - aim.seen < 2.5 ? clamp(1 - Math.hypot(aim.tx, aim.ty)) : 0, wake = part(u, .92, 1.3);
    // The pupil: it swallows the swarm, opens for whoever comes close, and draws in before it takes you along
    const size = w * .18 * (1 + .2 * near) * (1 + .22 * Math.sin(part(u, .72, 1.06) * Math.PI * 3) * (1 - part(u, .72, 1.06))) * (1 - .3 * hold(u, DIVE - .32, DIVE - .06, DIVE, DIVE + .16));
    const rise = io(part(u, .12, .98)), wide = into(part(u, DIVE, DIVE + .42)), grow = into(part(u, DIVE, DIVE + .52));
    const idle = now - aim.seen > 2.5, glance = u < 1.55 ? -part(u, 1.28, 1.45) : mix(-1, 1, smooth(part(u, 1.55, 1.75)));
    eyeX = mix(eyeX, idle ? glance * .8 * (1 - part(u, 2.1, 2.4)) + Math.sin(t * .7) * .12 : aim.tx, .11); eyeY = mix(eyeY, idle ? Math.sin(t * .9) * .1 : aim.ty, .11);
    if (t > blinkAt + .34) blinkAt = t + 2.6 + Math.random() * 3.4;
    const blink = u > 1.45 && u < DIVE ? Math.sin(part(t, blinkAt, blinkAt + .32) * Math.PI) : 0, k = (1 - smooth(part(u, DIVE - .3, DIVE))) * part(u, 1.05, 1.3);
    const c = {x: mix(e.x, W / 2, grow), y: mix(e.y, H / 2, grow)}, x = c.x + eyeX * w * .3 * k, y = c.y + eyeY * w * .13 * k, pos = between(at.dot, {x, y}, rise, H * .1);
    const open = back(part(u, .98, 1.32)) * (1 - blink) * mix(1, 1.5, wide), W2 = mix(w, Math.max(W, H) * 3, wide), r = mix(mix(at.dot.w / 2, size, rise), Math.hypot(W, H) * .62, grow);
    const eye: Eye = {x: c.x, y: c.y, w: W2, open, iris: {x, y}, R: w * .465 * (1 + wide * 6), r, grown: part(u, 1.08, 1.5), lash: part(u, 1.14, 1.6), t, alpha: 1};
    if (rise === 1) eyeBack(low, eye);
    dial(low, c.x, c.y, w * .93 * (1 + wide * 3), u * .8 + t * .1 + eyeX * .06, hold(u, 1.2, 1.6, DIVE - .1, DIVE + .2));
    if (u > 1.02) {
      const pose: Pose = {x, y, u: w * .54 * (1 + wide * 6), rx: -eyeY * .5 * k, ry: eyeX * .75 * k, rz: t * .03 + wide * 1.4};
      space.dots({from: "point", to: "iris", m: part(u, 1.06, 1.55), t, a: {x, y, u: size}, b: pose, grow: 1.15, burst: .5, light: true, alpha: 1 - smooth(part(wide, .45, 1)), lid: [c.x, c.y, W2, W2 * .62, ...lidEdges(open)]});
    }
    if (grow > 0) space.fill({x, y}, r);
    ctx.save();
    if (rise === 1) { lids(ctx, c.x, c.y, W2, open); ctx.clip(); }
    ball(ctx, pos.x, pos.y, r, GREEN, {glow: .4 * wake * (1 - grow), alpha: 1 - smooth(part(grow, .02, .3))});
    ctx.restore();
    if (wake && wide < 1) eyeFront(ctx, {...eye, open: Math.max(open, .004), alpha: 1 - smooth(wide)}, smooth(wake));
  }
  const wink = () => { if (u > 1.3 && u < DIVE) blinkAt = now; };

  let covered = false;
  function dive(t: number) {
    const D = DIVE, sweep = part(u, D + 1.62, D + 2.34);
    if (u < D + .1 || u > KINDS_FROM - .05) return;
    const far = Math.hypot(W, H), blue = into(part(u, D + .98, D + 1.34)) * far * .75, r = Math.min(W, H) * .062 * back(part(u, D + .5, D + .85)), c = {x: W / 2 + aim.x * 14, y: H / 2 + aim.y * 10};
    if (sweep < 1) {
      if (u > D + .52) space.fill(middle(), far, {inner: blue, at: c, glow: part(u, D + .4, D + .8)});
      space.fly(part(u, D + .12, D + 2.1), t, smooth(part(u, D + .42, D + .64)), clamp(rush));
    }
    covered = u > D + .45 && sweep < .45;
    if (u < D + .5) return;
    const look = {glow: .6, stretch: 0};
    if (sweep) return bands(ctx, W, H, sweep, [["green", .5], ["fog", .24], ["paper", 0]], {...between(c, middle(), sweep), r}, GREEN);
    if (blue < r) { ball(ctx, c.x, c.y, r, BLUE, look); if (blue > 1) { ctx.save(); circle(ctx, c.x, c.y, blue); ctx.clip(); ball(ctx, c.x, c.y, r, GREEN, look); ctx.restore(); } }
    else ball(ctx, c.x, c.y, r, GREEN, look);
  }

  /* 3. The dots become one kind of file after another, each turning in the air */
  const K = KINDS_FROM;
  function pose(i: number): Pose {
    const f = at.figure, v = u - K - i, near = out(clamp(v / .55 + .5)), drift = (v - .4) * 2.2, size = Math.min(f.w * .5, f.h * .8), ax = aim.x * .09, ay = -aim.y * .07;
    const lean = [[mix(.75, .05, near), mix(-.95, .16, near) + drift * .16, 0], [mix(-.5, .04, near), mix(1.05, -.18, near) - drift * .16, 0], [mix(1.3, .12, near), drift * .22, mix(-.35, 0, near)],
      [mix(.5, .16, near), mix(-1.2, .3, near) + drift * .3, 0], [-.36, 0, .16]][i];
    return {x: f.x, y: f.y, u: size, rx: lean[0] + ay, ry: lean[1] + ax, rz: lean[2]};
  }
  function kinds(t: number) {
    if (u < K - .12 || u > LENS + .42) return;
    const i = clamp(Math.floor(u - K + .32), 0, 4), m = i ? part(u, K + i - .32, K + i + .16) : part(u, K - .1, K + .32), here = pose(i), r = here.u * .022;
    const see = (x: number, y: number, z = 0, n = i) => space.see(n === i ? here : pose(n), x, y, z), away = part(u, LENS, LENS + .3);
    const head = mix(-.82, .5, part(u, K + 2.95, K + 3.75)) + Math.sin(t * .8) * .02, c = middle();
    if (away < 1) space.dots(away ? {from: "globe", to: "point", m: away, t, a: here, b: {...c, u: 40}, burst: .3, alpha: 1 - smooth(part(away, .5, 1))}
      : {from: i ? KINDS[i - 1].shape : "point", to: KINDS[i].shape, m, t, a: i ? pose(i - 1) : {...c, u: 1}, b: here, head, grow: tall ? 1.25 : 1.06});

    const rules = i === 2 ? hold(u, K + 2.06, K + 2.26, K + 2.62, K + 2.74) : 0; // the lines of the table
    if (rules) for (let n = 0; n < 9; n++) { const k = io(part(u, K + 2.02 + n * .014, K + 2.24 + n * .014)); line(see(-.96, -.51 + n * .145), see(mix(-.96, 1.02, k), -.51 + n * .145), .2 * rules); }
    const bar = i === 1 ? hold(u, K + 1.1, K + 1.24, K + 1.64, K + 1.74) : 0, row = mix(-.1375, .14, io(part(u, K + 1.38, K + 1.5)));
    const plate = (x: number, y: number, w: number, h: number) => { ctx.beginPath(); for (const [a, b] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]) { const p = see(a, b); ctx.lineTo(p.x, p.y); } ctx.closePath(); };
    if (bar) { plate(-.95, row - .046, 1.9, .092); ctx.globalAlpha = .1 * bar; ctx.fillStyle = GREEN.side; ctx.fill(); ctx.globalAlpha = 1; }
    const picked = i === 2 ? hold(u, K + 2.2, K + 2.32, K + 2.58, K + 2.68) : 0, hop = io(part(u, K + 2.38, K + 2.5));
    if (picked) { plate(mix(-.515, -.13, hop) - .07, mix(-.145, .145, hop) - .058, .37, .116); ctx.globalAlpha = picked; ctx.strokeStyle = "#0b7a5b"; ctx.lineWidth = 1.8; ctx.lineJoin = "round"; ctx.stroke(); ctx.globalAlpha = 1; }
    if (u < K) return ball(ctx, c.x, c.y, Math.min(W, H) * .062);

    // The ball: a bullet, a breakpoint, a cell, the place you are in a sound, a moon
    const keys: [number, Seen, number][] = [[0, {...c, z: 0, s: 1}, Math.min(W, H) * .062]];
    const go = (n: number, from: number, to: number, x: number, y: number, size: number) => { const p = see(x, y, 0, n), s = r * size * p.s; keys.push([n + from, p, s], [n + to, p, s]); };
    go(0, .16, .32, -.885, .14, 1); go(0, .38, .5, -.885, .2325, 1); go(0, .56, .74, -.885, .325, 1);
    go(1, .08, .38, -.9, -.1375, 1.2); go(1, .5, .74, -.9, .14, 1.2); go(2, .14, .38, -.555, -.145, 1.1); go(2, .5, .74, -.17, .145, 1.1); go(3, .06, .74, head, 0, 2);
    const v = u - K;
    if (v < 3.74) {
      const n = Math.max(0, keys.findLastIndex(k => v >= k[0])), a = keys[n], b = keys[n + 1] ?? a, k = b === a ? 0 : io(part(v, a[0], b[0])), p = between(a[1], b[1], k, Math.min(here.u * .16, Math.hypot(a[1].x - b[1].x, a[1].y - b[1].y) * .3));
      return ball(ctx, p.x, p.y, mix(a[2], b[2], k));
    }
    const globe = pose(4), a = t * .8, k = io(part(v, 3.74, 4.12)), R = tall ? .8 : .9, moon: Pose = {...globe, rx: -.34, rz: -.32}, on = space.see(moon, Math.cos(a) * R, 0, Math.sin(a) * R);
    const track = io(part(v, 3.86, 4.24)) * (1 - part(u, LENS, LENS + .16));
    const from = see(head, 0, 0, 3), hidden = on.z < 0 && k === 1 && !away;
    if (track) for (let n = 0, last = space.see(moon, R, 0, 0); n < 90 * track; n++) {
      const s = (n + 1) / 90 * TAU, next = space.see(moon, Math.cos(s) * R, 0, Math.sin(s) * R), l = next.z < 0 ? low : ctx;
      l.globalAlpha = next.z < 0 ? .2 : .42; l.strokeStyle = INK; l.lineWidth = 1.2; l.beginPath(); l.moveTo(last.x, last.y); l.lineTo(next.x, next.y); l.stroke(); last = next;
    }
    ctx.globalAlpha = low.globalAlpha = 1;
    let p = between(from, on, k), size = mix(r * 2 * from.s, r * 2.2 * on.s, k);
    if (away) { p = between(p, c, io(away)); size = mix(size, lead(), io(away)); }
    if (away < 1) ball(hidden ? low : ctx, p.x, p.y, size);
  }

  /* 4. A lens closes round the ball, and opens on the window */
  const lead = () => Math.min(W, H) * .032;
  function lens() {
    const v = u - LENS, small = Math.min(W, H) * .09, far = Math.hypot(W, H);
    if (v < 0 || v > .9) return;
    const f = at.figure, shut = io(part(v, .02, .32)), open = io(part(v, .38, .84)), c = between(f, middle(), shut);
    aperture(ctx, W, H, c.x, c.y, open ? mix(small, far * .72, open) : mix(far * .6, small, shut), v * 1.3 + open * 1.6 + now * .08, smooth(part(v, 0, .14)));
    if (v >= .3 && v < FOLDER - LENS) { const k = io(part(v, .44, FOLDER - LENS)), p = between(middle(), stand("shell"), k, H * .05); ball(ctx, p.x, p.y, mix(lead(), tip(), k)); }
  }

  /* 5. The window */
  const place = (x: number, y: number) => ({x: at.window.left + x * at.window.w, y: at.window.top + y * at.window.h});
  /** Where a place in the window is while the window leans. */
  const leaning = (p: Point): Point & {s: number} => {
    const b = at.window, a = panel.ry * Math.PI / 180, c = panel.rx * Math.PI / 180, x = (p.x - b.x) * panel.s, y = (p.y - b.y) * panel.s, z = -x * Math.sin(a), Y = y * Math.cos(c) - z * Math.sin(c), Z = y * Math.sin(c) + z * Math.cos(c), s = TILT / (TILT - Z);
    return {x: b.x + x * Math.cos(a) * s, y: b.y + (Y + panel.y * H) * s, s: s * panel.s};
  };
  const tip = () => Math.max(5.5, at.window.w * .0082), ballSize = () => Math.min(W, H) * .075;
  const stand = (name: Stop) => name === "dark" ? place(.897, .031) : place(.211, ROWS[name]);
  function folder() {
    const v = u - FOLDER;
    if (u > LENS + .28 && v < 3.8) windowEl.style.transform = `perspective(${TILT}px) translateY(${panel.y * H}px) rotateX(${panel.rx}deg) rotateY(${panel.ry}deg) scale(${panel.s})`;
    if (v < 0 || v >= 3.76) return;
    const hops = STOPS.filter(s => s[1] !== "readme"), n = hops.findLastIndex(s => v >= s[0]), [when, name] = hops[n], next = hops[n + 1], now = leaning(stand(name));
    let p: Point = now, r = tip() * now.s;
    if (next) { const k = io(part(v, next[0] - .3, next[0])), to = leaning(stand(next[1])); p = between(p, to, k, H * .13); r *= 1 + Math.sin(k * Math.PI) * 1.1; }
    const w = part(v, when, when + .3); if (w < 1 && v < 3.3) ring(ctx, now.x, now.y, r + out(w) * r * 5.5, .6 * (1 - w), {width: 1.8, color: name === "dark" ? "#fff" : "#0b7a5b"});
    const saved = part(v, 2.4, 2.75); if (saved && saved < 1) { const s = leaning(place(.3, .27)); ring(ctx, s.x, s.y, r + out(saved) * r * 9, .55 * (1 - saved), {width: 1.8, color: "#0b7a5b"}); }
    if (v > 3.3) { p = between(p, middle(), io(part(v, 3.3, 3.7)), -H * .04); r = mix(r, ballSize(), io(part(v, 3.4, 3.76))); }
    ball(ctx, p.x, p.y, r);
  }

  /* 6. A file with no end, and the ball rolling along it */
  const count = el("count");
  function long(t: number) {
    const v = u - ROAD;
    if (v < 0 || u >= SHARE) return;
    const come = io(part(v, 0, .3)), leave = io(part(v, 1.84, 2.2)), jump = (a: number, b: number, high: number) => Math.sin(part(v, a, b) * Math.PI) * high, hop = jump(.6, .86, 170) + jump(1.16, 1.46, 210) + jump(1.46, 1.58, 50);
    const p = road(low, W, H, v * 7600 + t * 190, {rise: out(part(v, 0, .46)), lift: part(v, 1.68, 2.12), hop}), c = middle(), on = {x: mix(mix(c.x, p.x, come), c.x, leave), y: mix(mix(c.y, p.y, come), c.y, leave)};
    shadow(low, p.ground.x, p.ground.y, p.r, hop / 200, come * (1 - part(v, 1.66, 1.84)));
    ball(ctx, on.x, on.y, mix(mix(ballSize(), p.r, come), ballSize(), leave));
    const text = "line " + (1 + Math.round(io(part(v, .3, 1.8)) * 2400000)).toLocaleString("en-US"); if (text !== count.textContent) count.textContent = text;
  }

  /* 7. One drop becomes two: a code, standing like a city until you look at it from above, and a phone */
  function share(t: number) {
    const v = u - SHARE, c = middle(), q = at.code, f = at.phone, R = ballSize();
    if (v < 0 || u > NETWORK + .62) return;
    const gap = io(part(v, .06, .68)), a = between(c, q, gap), b = between(c, f, gap), shrink = io(part(v, .62, .92)), sent = part(v, 1.98, 2.34), flat = io(part(v, 1.08, 1.42));
    for (const [k, s] of [[0, 2.6], [.08, 4.1]]) ring(ctx, c.x, c.y, R * s * mix(.4, 1, out(part(v, k, .39 + k))) + R * 3.6 * into(part(v, .39, .74)), .3 * part(v, k, .14 + k) * (1 - part(v, .44, .7)), {width: 1.3});
    if (v > .36 && v < .94) line(a, b, .34 * part(v, .36, .5) * (1 - part(v, .74, .9)));
    const beam = hold(v, 1.42, 1.54, 1.8, 1.92);
    if (beam) { // light from the phone runs over the code
      const s = Math.sin(part(v, 1.42, 1.92) * TAU) * q.h * .34, dx = q.x - f.x, dy = q.y - f.y, len = Math.hypot(dx, dy), nx = -dy / len, ny = dx / len, far = 1 + q.w * .5 / len;
      const g = ctx.createLinearGradient(f.x, f.y, f.x + dx * far, f.y + dy * far); g.addColorStop(0, "rgba(43,134,255,.5)"); g.addColorStop(1, "rgba(43,134,255,.04)");
      const edge = (k: number): [number, number] => [f.x + dx * far + nx * (s + k * q.h * .2), f.y + dy * far + ny * (s + k * q.h * .2)];
      ctx.globalAlpha = beam; ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(f.x, f.y); ctx.lineTo(...edge(-1)); ctx.lineTo(...edge(1)); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
    }
    if (v > .62) {
      const code: Pose = {x: q.x, y: q.y + (1 - flat) * q.h * .1, u: q.w / 1.16 * mix(.86, 1, flat), rx: mix(.92, 0, flat), rz: mix(.6 + (v - 1) * .9, 0, flat)};
      space.dots({from: "point", to: "code2d", m: part(v, .62, 1.06), t, a: {...a, u: 1}, b: code, square: 1, city: (1 - flat) * (1 + .12 * Math.sin(t * 1.4)), flat, burst: .5});
    }
    if (v < .62) return drop(ctx, {...a, r: R}, {...b, r: R});
    ball(ctx, a.x, a.y, R * (1 - shrink));
    if (sent < .2) ball(ctx, f.x, f.y, mix(R, R * .3, shrink) * (1 - smooth(sent * 5)), BLUE, {glow: beam * 1.2});
    for (let i = 0; i < 9; i++) {
      const k = part(v, 1.7 + i * .03, 2.04 + i * .03); if (!k || k === 1) continue;
      const way = (s: number): [number, number] => { const p = between({x: q.x + (tall ? 0 : q.w * .55), y: q.y + (tall ? q.h * .5 : 0)}, f, io(clamp(s)), tall ? 0 : H * (.19 - i * .014)); return [p.x + (tall ? Math.sin(clamp(s) * Math.PI) * W * (.1 + i * .02) : 0), p.y]; };
      trail(ctx, way, k, .22, .5, {width: 1.4, color: "#0b7a5b", steps: 14}); ball(ctx, ...way(k), R * (.13 - i * .005));
    }
    const w = part(v, 2.02, 2.4); if (w && w < 1) ring(ctx, f.x, f.y, out(w) * f.h * .75, .3 * (1 - w), {width: 1.6});
  }

  /* 8. The green of the ball fills the view: a network to drift through. Then it draws back into the ball. */
  function network() {
    const v = u - NETWORK;
    if (v < 0) return;
    const fill = io(part(v, .02, .56)), shut = io(part(v, 1.68, 2.18)), f = at.phone, n = at.net, c = middle(), core = {x: W / 2, y: H * .4}, R = ballSize() * .8, far = Math.hypot(W, H);
    const hole = {...(shut ? between(core, c, shut) : between(f, core, fill)), r: shut ? mix(far * .64, R, shut) : fill * far * .9};
    covered = fill > .8 && shut < .25;
    if (shut < 1) space.fill(hole, hole.r, {glow: .35 * fill});
    if (v > .46 && shut < 1) {
      space.weave(hole, n.w * .3, part(v, .48, 1.24), mix(.55, 1.5, part(v, .46, 2.18)), hole);
      ctx.save(); circle(ctx, hole.x, hole.y, hole.r); ctx.clip(); ball(ctx, hole.x, hole.y, R * .85 * back(part(v, .46, .66)) * (1 - smooth(part(shut, .4, .8))), BLUE, {glow: 1.05}); ctx.restore();
    }
    if (shut > .5) ball(ctx, hole.x, hole.y, hole.r, GREEN, {alpha: smooth(part(shut, .55, .95))});
  }

  /* 9. Off the stage: down to the play button, then on to the last dot */
  let landed = 0;
  function onward(t: number, y: number) {
    const button = play();
    if (y <= film) { if (button) button.style.opacity = "0"; return; }
    const from = {x: W / 2, y: H / 2 + film - y}, p = {x: at.play.x, y: at.play.y - y}, l = {x: at.last.x, y: at.last.y - y}, r0 = ballSize() * .8, r1 = at.play.w / 2, r2 = at.last.w / 2;
    const down = io(part(y, film, Math.min(film + H * .72, at.play.y - H * .5))), leave = part(y, at.last.y - H * 1.02, at.last.y - H * .52), watching = "playing" in screen.dataset;
    if (button) { button.style.opacity = String(smooth(part(down, .8, 1))); button.style.visibility = leave > .02 ? "hidden" : ""; }
    if (down < 1 && !watching) { // it drops through a coil
      const turns = 6, from0 = from.y + r0, long = Math.max(p.y - from0, 1); ctx.strokeStyle = SLATE; ctx.lineWidth = 1.2;
      for (let i = 0; i < turns * 26; i++) {
        const s = i / turns / 26, a = s * turns * TAU, b = a + TAU / 26, R = (r0 * 1.5 + 26 * Math.sin(t * 1.4 + s * 7)) * (1 + .5 * Math.sin(s * Math.PI)), seen = hold(down, s * .8 - .12, s * .8, s * .8 + .2, s * .8 + .5) * part(y, film, film + 60);
        if (seen <= 0) continue;
        ctx.globalAlpha = seen * (Math.sin(a) < 0 ? .3 : .75); ctx.beginPath(); ctx.moveTo(p.x + Math.cos(a) * R, from0 + s * long + Math.sin(a) * R * .26); ctx.lineTo(p.x + Math.cos(b) * R, from0 + (s + 1 / turns / 26) * long + Math.sin(b) * R * .26); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    if (leave <= 0) { if (!watching) { const c = between(from, p, down); ball(ctx, c.x, c.y, mix(r0, r1, down) * (button?.matches(":hover") ? 1.07 : 1)); } return; }
    const way = (k: number): [number, number] => { const e = smooth(clamp(k)), c = between(p, l, e), a = io(part(e, .3, .72)) * TAU, R = Math.min(W * .16, 150); return [c.x + Math.sin(e * Math.PI) * Math.min(W * .3, 420) - Math.sin(a) * R, c.y - (1 - Math.cos(a)) * R]; }; // and once around on the way
    if (leave < 1) trail(ctx, way, leave, .5, .6 * Math.sin(leave * Math.PI), {width: 1.6, steps: 60});
    if (leave === 1 && !landed) landed = now; if (leave < 1) landed = 0;
    const hop = landed ? Math.max(0, Math.sin(clamp((now - landed) / .5) * Math.PI)) * r2 * 1.1 : 0;
    if (landed && now - landed < 1.6) { const w = (now - landed) / 1.6; ring(ctx, l.x, l.y, r2 + out(w) * r2 * 6, .4 * (1 - w), {width: 1.4}); }
    const [x, yy] = way(leave); ball(ctx, x, yy - hop, mix(r1 * .9, r2, io(clamp(leave * 1.5))));
    if (leave === 1) { ctx.globalAlpha = (t * 1.1) % 1 < .55 ? .55 : 0; ctx.fillStyle = SLATE; ctx.fillRect(l.x + r2 * 2.3, l.y - r2 * 5.6, Math.max(3, r2 * .2), r2 * 7); ctx.globalAlpha = 1; } // the terminal is waiting
  }

  let slow = 0;
  function frame(time: number, delta: number) {
    lenis.raf(time * 1000);
    const dt = Math.min(delta / 1000, 1), y = scrollY, onStage = y < film + H; now += dt;
    slow = delta > 24 && delta < 200 ? slow + 1 : Math.max(0, slow - .5); if (slow > 45) { slow = 0; space.ease(); }
    u = shotLine.time(); rush = mix(rush, Math.abs(lenis.velocity) / 60, .12); aim.x = mix(aim.x, aim.tx, .06); aim.y = mix(aim.y, aim.ty, .06); covered = false;
    ctx.clearRect(0, 0, W, innerHeight); ctx.lineCap = "round";
    if (onStage) {
      space.begin(now, aim, y, 1 - hold(u, .75, 1.05, DIVE, DIVE + .4) - hold(u, ROAD, ROAD + .3, SHARE - .4, SHARE - .1));
      const idle = !(u < DIVE + .6 || (u > K + 3.7 && u < LENS + .42) || (u >= ROAD && u < SHARE)); if (idle !== lowHidden) under.style.visibility = (lowHidden = idle) ? "hidden" : "";
      if (!idle) { low.clearRect(0, 0, W, H); low.lineCap = "round"; }
      const above = u > NETWORK; if (above !== raised) spaceEl.style.zIndex = (raised = above) ? "4" : "";
      ctx.save(); if (y > film) ctx.translate(0, film - y);
      start(now); look(now); dive(now); kinds(now); lens(); folder(); long(now); if (y <= film) { share(now); network(); }
      ctx.restore(); space.render();
    }
    onward(now, y);
    top.classList.toggle("light", covered && y <= film + 40); top.classList.toggle("solid", y > film + H * .4);
  }
  let lowHidden = false, raised = false;

  // Letters are measured once the fonts are there; and again, from the start, when the page changes size.
  let scene: gsap.Context | undefined, wait = 0, size = "";
  const set = (first = false) => { scene?.revert(); lenis.resize(); measure(); size = `${W} ${H} ${document.body.offsetHeight}`; scene = gsap.context(() => direct(first)); ScrollTrigger.refresh(); };
  const again = () => { clearTimeout(wait); wait = window.setTimeout(() => { if (size !== `${document.documentElement.clientWidth} ${stage.clientHeight} ${document.body.offsetHeight}`) set(); }, 120); };
  const watch = new ResizeObserver(again);
  Promise.all([document.fonts.load('680 40px "Instrument Sans Variable"'), document.fonts.load('600 40px "JetBrains Mono Variable"')]).then(() => {
    if (stopped) return;
    for (const img of [...screens, page]) img.decode().catch(() => {}); // ready before they are needed
    const back = scrollY > innerHeight * .1; if (back) now = 9; // came back to the middle: no need for the entrance
    set(!back); space.warm();
    lenis.on("scroll", ScrollTrigger.update); addEventListener("pointermove", follow, {passive: true}); addEventListener("pointerdown", wink); watch.observe(document.body); watch.observe(stage);
    gsap.ticker.lagSmoothing(0); gsap.ticker.add(frame);
  });
  return () => { stopped = true; clearTimeout(wait); watch.disconnect(); removeEventListener("pointermove", follow); removeEventListener("pointerdown", wink); gsap.ticker.remove(frame); scene?.revert(); lenis.destroy(); space.dispose(); };
}
