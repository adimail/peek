/* Drawing kit: one glossy ball, hairlines, and one set of dots that rearranges into everything else. */

// The QR code for this page. Each part is one row of modules, in hex.
const CODE = "1fc8647f/105d2741/174a925d/1755295d/175cae5d/10409841/1fd5557f/116200/bd23bda/1f2ece12/1d1f8ec/1522ab39/1ede41c2/16aec455/10581329/1f31911e/1cc64128/1da41e18/196cbe1d/1c9340f7/1ce0f9fc/1d7d1c/1fcae754/10568b18/175f17f0/175e0c2a/174d65bb/105b201d/1fc3c338".split("/");
const SIDE = CODE.length;

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export interface Point { x: number; y: number }
export interface Round extends Point { r: number }
/** The middle of a drawing, and how big one unit in it is. */
export interface Box extends Point { u: number }
export interface Tone { core: string; hi: string; side: string }
type Spot = [x: number, y: number, size: number, color: number];
export type Shape = "iris" | "text" | "code" | "table" | "wave" | "globe" | "code2d" | "list" | "point";
type Path = (t: number) => [number, number];
const modules = CODE.flatMap((row, y) => [...parseInt(row, 16).toString(2).padStart(SIDE, "0")]
  .flatMap((bit, x): [number, number][] => bit === "1" ? [[x, y]] : []));

export const N = modules.length; // as many dots as the code has dark squares
export const INK = "#17211d", SLATE = "#8fa39c", PAPER = "#f4f5f4";
export const TAU = Math.PI * 2;
export const TONES = [INK, SLATE, "#0b7a5b", "#1f5ee0"];
export function random(seed: number) { return () => (seed = seed * 16807 % 2147483647) / 2147483647; }

export const clamp = (x: number, a = 0, b = 1) => Math.min(Math.max(x, a), b);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** How far t is from a to b, 0 to 1. */
export const part = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
export const io = (t: number) => t < .5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2;
export const smooth = (t: number) => t * t * (3 - 2 * t);
export const out = (t: number) => 1 - (1 - t) ** 4;
export const into = (t: number) => t ** 3;
/** Lands a little too far, then settles. */
export const back = (t: number) => 1 + 2.4 * (t - 1) ** 3 + 1.4 * (t - 1) ** 2;
/** In over [a, b], out over [c, d]. */
export const hold = (t: number, a: number, b: number, c: number, d: number) => smooth(part(t, a, b)) * (1 - smooth(part(t, c, d)));

/* The ball */

export const GREEN: Tone = {core: "#03382a", hi: "#22d39a", side: "#0c8a86"};
export const BLUE: Tone = {core: "#00126b", hi: "#2b86ff", side: "#3a1fc4"};

const alpha = (hex: string, a: number) => `rgba(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join()},${a})`;

function shade(ctx: Ctx, x: number, y: number, r: number, tone: Tone): [string, CanvasGradient, CanvasGradient] {
  // Light from the upper left, a cooler glow from the right, a dark heart.
  const side = ctx.createRadialGradient(x + r * 1.05, y - r * .1, 0, x + r * 1.05, y - r * .1, r * 1.25);
  side.addColorStop(0, alpha(tone.side, .85)); side.addColorStop(1, alpha(tone.side, 0));
  const hi = ctx.createRadialGradient(x - r * .62, y - r * .86, 0, x - r * .5, y - r * .66, r * 1.5);
  hi.addColorStop(0, tone.hi); hi.addColorStop(.38, alpha(tone.hi, .55)); hi.addColorStop(1, alpha(tone.hi, 0));
  return [tone.core, side, hi];
}

interface BallLook { halo?: number; glow?: number; stretch?: number; angle?: number; alpha?: number }
export function ball(ctx: Ctx, x: number, y: number, r: number, tone = GREEN, {halo = 0, glow = 0, stretch = 0, angle = 0, alpha: a = 1}: BallLook = {}) {
  if (r < .2 || a <= 0) return;
  ctx.save();
  ctx.globalAlpha *= a;
  if (glow) {
    const g = ctx.createRadialGradient(x, y, r * .8, x, y, r * (1.6 + glow));
    g.addColorStop(0, `rgba(255,255,255,${.95 * Math.min(glow, 1)})`); g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g; circle(ctx, x, y, r * (1.6 + glow)); ctx.fill();
  }
  if (halo) {
    ctx.fillStyle = "#fff"; circle(ctx, x, y, r * (1 + .62 * halo)); ctx.fill();
    ctx.strokeStyle = alpha(INK, .28 * halo); ctx.lineWidth = Math.max(1, r * .045); ctx.stroke();
  }
  ctx.translate(x, y); ctx.rotate(angle); ctx.scale(1 + stretch, 1 / (1 + stretch)); ctx.rotate(-angle);
  for (const fill of shade(ctx, 0, 0, r, tone)) { ctx.fillStyle = fill; circle(ctx, 0, 0, r); ctx.fill(); }
  ctx.restore();
}

/** Two balls that are still, or almost, one drop: they share a skin until they part. */
export function drop(ctx: Ctx, a: Round, b: Round, toneA = GREEN, toneB = BLUE) {
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), both = a.r + b.r, reach = both * 1.6;
  if (d >= reach) { ball(ctx, a.x, a.y, a.r, toneA); ball(ctx, b.x, b.y, b.r, toneB); return; }
  const skin = new Path2D();
  skin.arc(a.x, a.y, a.r, 0, TAU); skin.moveTo(b.x + b.r, b.y); skin.arc(b.x, b.y, b.r, 0, TAU);
  if (d > 1 && d > Math.abs(a.r - b.r)) {
    const pull = 1 - d / reach, turn = Math.atan2(dy, dx), overlap = d < both;
    const u1 = overlap ? Math.acos(clamp((a.r * a.r + d * d - b.r * b.r) / (2 * a.r * d), -1, 1)) : 0;
    const u2 = overlap ? Math.acos(clamp((b.r * b.r + d * d - a.r * a.r) / (2 * b.r * d), -1, 1)) : 0;
    const spread = Math.acos(clamp((a.r - b.r) / d, -1, 1)), v = mix(.18, .66, smooth(pull));
    const at = (c: Round, angle: number): [number, number] => [c.x + c.r * Math.cos(angle), c.y + c.r * Math.sin(angle)];
    const a1 = turn + u1 + (spread - u1) * v, a2 = turn - u1 - (spread - u1) * v;
    const b1 = turn + Math.PI - u2 - (Math.PI - u2 - spread) * v, b2 = turn - Math.PI + u2 + (Math.PI - u2 - spread) * v;
    const [p1, p2, p3, p4] = [at(a, a1), at(a, a2), at(b, b1), at(b, b2)];
    const h = Math.min(v * 2.4, Math.hypot(p1[0] - p3[0], p1[1] - p3[1]) / both) * Math.min(1, d * 2 / both);
    const arm = (p: [number, number], angle: number, r: number): [number, number] => [p[0] + Math.cos(angle) * r * h, p[1] + Math.sin(angle) * r * h];
    // Same direction as the circles, so the outlines add up instead of cancelling out.
    skin.moveTo(...p2); skin.bezierCurveTo(...arm(p2, a2 + Math.PI / 2, a.r), ...arm(p4, b2 - Math.PI / 2, b.r), ...p4);
    skin.lineTo(...p3); skin.bezierCurveTo(...arm(p3, b1 + Math.PI / 2, b.r), ...arm(p1, a1 - Math.PI / 2, a.r), ...p1); skin.closePath();
  }
  const [, sideA, hiA] = shade(ctx, a.x, a.y, a.r, toneA), [, sideB, hiB] = shade(ctx, b.x, b.y, b.r, toneB);
  const near = clamp((both - d) / both), blend = mix(.12, .5, near);
  const core = ctx.createLinearGradient(a.x, a.y, a.x + (d ? dx : 1), a.y + dy);
  core.addColorStop(clamp(.5 - blend), toneA.core); core.addColorStop(clamp(.5 + blend), toneB.core);
  const one = smooth(clamp(d / both * 1.6)); // at the very start it is all the first ball
  ctx.save(); ctx.clip(skin); ctx.fillStyle = one < 1 ? toneA.core : core; ctx.fill(skin);
  if (one < 1) { ctx.globalAlpha = one; ctx.fillStyle = core; ctx.fill(skin); ctx.globalAlpha = 1; }
  for (const [fill, k] of [[sideB, one], [hiB, one], [sideA, 1 - smooth(clamp(d / both * 1.3 - .3)) * .55], [hiA, 1]] as [CanvasGradient, number][]) { ctx.globalAlpha = k; ctx.fillStyle = fill; ctx.fill(skin); }
  ctx.restore();
}

/* Lines */

export function circle(ctx: Ctx, x: number, y: number, r: number, from = 0, to = TAU) { ctx.beginPath(); ctx.arc(x, y, Math.max(r, 0), from, to); }

export function ring(ctx: Ctx, x: number, y: number, r: number, a = .25, {width = 1, from = 0, sweep = 1, color = INK} = {}) {
  if (a <= 0 || sweep <= 0) return;
  circle(ctx, x, y, r, from, from + TAU * sweep);
  ctx.strokeStyle = color; ctx.globalAlpha = a; ctx.lineWidth = width; ctx.stroke(); ctx.globalAlpha = 1;
}

/** A line behind something that moves: at(t) gives [x, y], and older parts fade away. */
export function trail(ctx: Ctx, at: Path, t: number, length: number, a = .5, {width = 1.2, color = INK, steps = 40} = {}) {
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = "round";
  let last = at(t);
  for (let i = 1; i <= steps; i++) {
    const next = at(t - length * i / steps);
    ctx.globalAlpha = a * (1 - i / steps);
    ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...next); ctx.stroke();
    last = next;
  }
  ctx.globalAlpha = 1;
}

/* The eye */

/** How far up the upper lid is, and how far down the lower one. The upper one does most of the moving. */
export const lidEdges = (open: number, low = .3): [number, number] => [mix(-low, 1, open), mix(low, .84, open)];
/** The outline of an eye. open: 0 shut, 1 open. low: how far down the lids meet. */
export function lids(ctx: Ctx, x: number, y: number, w: number, open: number, low = .3) {
  const [up, down] = lidEdges(open, low).map(v => v * w * .62 * 1.22);
  ctx.beginPath(); ctx.moveTo(x - w, y);
  ctx.bezierCurveTo(x - w * .52, y - up, x + w * .52, y - up, x + w, y);
  ctx.bezierCurveTo(x + w * .52, y + down, x - w * .52, y + down, x - w, y);
  ctx.closePath();
}

export interface Eye extends Point {
  /** Half its width. */ w: number; open: number; low?: number; /** Where it looks. */ iris: Point; /** The iris and the pupil. */ R: number; r: number;
  /** How far the iris has grown, and the lashes. */ grown: number; lash: number; t: number; alpha?: number;
}
const strand = random(23), FIBRES = Array.from({length: 190}, (_, i) => ({a: (i + strand() * .8) / 190 * TAU, from: strand(), to: strand(), bend: strand() - .5, late: strand(), kind: strand()}));

/** The white and the iris: everything behind the pupil. */
export function eyeBack(ctx: Ctx, {x, y, w, open, low, iris, R, r, grown, t, alpha: a = 1}: Eye) {
  if (a <= 0 || open <= .01) return;
  const h = w * .62, {x: X, y: Y} = iris;
  ctx.save(); ctx.globalAlpha *= a; lids(ctx, x, y, w, open, low); ctx.clip();
  const white = ctx.createRadialGradient(x, y, w * .2, x, y, w); white.addColorStop(0, "#fff"); white.addColorStop(.7, "#f6f9f8"); white.addColorStop(1, "#d3deda");
  ctx.fillStyle = white; ctx.fillRect(x - w, y - h * 1.4, w * 2, h * 2.8);
  if (grown > 0) {
    const size = R * out(grown), disc = ctx.createRadialGradient(X, Y, r * .6, X, Y, size);
    disc.addColorStop(0, "#effcf6"); disc.addColorStop(.3, "#a5ecd0"); disc.addColorStop(.62, "#2bb488"); disc.addColorStop(.9, "#0a7759"); disc.addColorStop(1, "#053f30");
    ctx.fillStyle = "rgba(9,70,54,.13)"; circle(ctx, X, Y, size * 1.07); ctx.fill();
    ctx.fillStyle = disc; circle(ctx, X, Y, size); ctx.fill();
    // Fibres, reaching out from the pupil one after another and never quite still
    ctx.lineCap = "round";
    for (const [k, color, width, see] of [[0, "#03382a", .011, .5], [1, "#ffffff", .0085, .62], [2, "#7df0c6", .012, .8], [3, "#1c62e6", .0095, .6]] as const) {
      ctx.beginPath();
      for (const f of FIBRES) {
        if ((f.kind < .36 ? 0 : f.kind < .7 ? 1 : f.kind < .9 ? 2 : 3) !== k) continue;
        const own = io(clamp(grown * 1.7 - f.late * .7)); if (!own) continue;
        const from = r * (.96 + f.from * .5), to = mix(from, R * (.66 + .3 * f.to + .02 * Math.sin(t * 1.3 + f.late * 20)), own), mid = f.a + f.bend * .16 + Math.sin(t * .8 + f.a * 3) * .012;
        ctx.moveTo(X + Math.cos(f.a) * from, Y + Math.sin(f.a) * from);
        ctx.quadraticCurveTo(X + Math.cos(mid) * (from + to) / 2, Y + Math.sin(mid) * (from + to) / 2, X + Math.cos(f.a) * to, Y + Math.sin(f.a) * to);
      }
      ctx.strokeStyle = color; ctx.lineWidth = R * width; ctx.globalAlpha = a * see; ctx.stroke();
    }
    ctx.globalAlpha = a * grown; ctx.strokeStyle = "#04352a"; ctx.lineWidth = R * .035; circle(ctx, X, Y, size * .985); ctx.stroke();
  }
  // The upper lid throws a little shade
  const top = y - h * .915 * lidEdges(open, low)[0], shade = ctx.createLinearGradient(0, top, 0, top + h * .75);
  shade.addColorStop(0, "rgba(6,48,36,.42)"); shade.addColorStop(.35, "rgba(6,48,36,.12)"); shade.addColorStop(1, "rgba(6,48,36,0)");
  ctx.globalAlpha = a; ctx.fillStyle = shade; ctx.fillRect(x - w, y - h * 1.4, w * 2, h * 2.8);
  ctx.restore();
}

/** The light in the pupil, the lids and the lashes: everything in front. drawn: how much of the outline is there. */
export function eyeFront(ctx: Ctx, {x, y, w, open, low, iris, r, lash, t, alpha: a = 1}: Eye, drawn = 1, color = "#fff") {
  if (a <= 0) return;
  const h = w * .62, [top] = lidEdges(open, low);
  ctx.save(); ctx.globalAlpha *= a; const full = ctx.globalAlpha; ctx.lineCap = "round"; ctx.strokeStyle = ctx.fillStyle = color;
  if (open > .02 && lash > 0) {
    ctx.save(); lids(ctx, x, y, w, open, low); ctx.clip(); ctx.fillStyle = "#fff";
    ctx.globalAlpha = full * .92 * lash; ctx.beginPath(); ctx.ellipse(iris.x - r * .36, iris.y - r * .42, r * .24, r * .15, -.7, 0, TAU); ctx.fill();
    ctx.globalAlpha = full * .5 * lash; circle(ctx, iris.x + r * .4, iris.y + r * .44, r * .07); ctx.fill(); ctx.restore();
  }
  // Lashes swing down with the lid
  ctx.globalAlpha = full; ctx.lineWidth = w * .0085; ctx.beginPath();
  const LASHES = 17, up = clamp((top + .3) / 1.3, 0, 1.15);
  for (let i = 0; i < LASHES; i++) {
    const s = mix(-.84, .9, i / (LASHES - 1)), own = back(clamp(lash * 1.9 - i / LASHES * .9)); if (own <= 0) continue;
    const bx = x + w * (1.14 * s - .14 * s ** 3), by = y - .915 * (1 - s * s) * h * top, fan = s * .95 + Math.sin(t * 1.1 + i) * .012, long = w * (.085 + .055 * (1 - Math.abs(s - .25))) * own;
    const dx = Math.sin(fan) * long, dy = mix(.8, -Math.cos(fan), up) * long;
    ctx.moveTo(bx, by); ctx.quadraticCurveTo(bx + dx * .3, by + dy * .75, bx + dx * 1.15, by + dy);
  }
  ctx.stroke();
  // The fold above
  const fold = smooth(clamp(lash * 1.4 - .3)), lift = h * (1.22 * Math.max(top, .25) + .42);
  ctx.globalAlpha = full * .55 * fold; ctx.lineWidth = w * .006; ctx.beginPath(); ctx.moveTo(x - w * .93, y - h * .3); ctx.bezierCurveTo(x - w * .5, y - lift, x + w * .5, y - lift, x + w * .95, y - h * .26); ctx.stroke();
  if (drawn > 0) { ctx.globalAlpha = full; ctx.lineWidth = w * .0125; ctx.setLineDash([drawn * w * 5.4, w * 40]); lids(ctx, x, y, w, open, low); ctx.stroke(); ctx.setLineDash([]); }
  ctx.restore();
}

/** Marks that turn around the eye, as on a lens. */
export function dial(ctx: Ctx, x: number, y: number, R: number, turn: number, a: number, color = "#fff") {
  if (a <= 0) return;
  ctx.save(); ctx.globalAlpha *= a; ctx.strokeStyle = color; ctx.lineCap = "butt";
  for (const [side, from] of [[0, -Math.PI / 2], [1, Math.PI / 2]] as const) {
    const wide = 1.02 * smooth(clamp(a * 1.4 - .2));
    ctx.lineWidth = Math.max(1, R * .004); circle(ctx, x, y, R, from - wide, from + wide); ctx.stroke(); circle(ctx, x, y, R * 1.12, from - wide * .62, from + wide * .62); ctx.stroke();
    ctx.beginPath();
    for (let i = -40; i < 40; i++) { // ticks slide along the arc
      const s = (i + ((turn * 9) % 1)) / 40 * 1.1; if (Math.abs(s) > wide) continue;
      const b = from + s, major = (((i - Math.floor(turn * 9)) % 5) + 5) % 5 === 0, long = R * (major ? .05 : .025);
      ctx.moveTo(x + Math.cos(b) * R, y + Math.sin(b) * R); ctx.lineTo(x + Math.cos(b) * (R + long), y + Math.sin(b) * (R + long));
    }
    ctx.stroke();
    const s = from + Math.sin(turn * 1.7 + side * 2) * wide * .9;
    ball(ctx, x + Math.cos(s) * R * 1.12, y + Math.sin(s) * R * 1.12, R * .026, side ? BLUE : GREEN);
  }
  ctx.restore();
}

/* A room full of balls, some of them out of focus */

export const STONE: Tone = {core: "#5f7a70", hi: "#eef5f2", side: "#9db4ab"};
const sprites = new Map<string, OffscreenCanvas>();
/** A ball with soft edges. soft: 0 sharp, 1 very blurred. */
export function orb(ctx: Ctx, x: number, y: number, r: number, tone: Tone, soft: number, a = 1) {
  if (r < .5 || a <= 0) return;
  const step = Math.round(clamp(soft) * 8) / 8, key = tone.core + step;
  let made = sprites.get(key);
  if (!made) {
    made = new OffscreenCanvas(320, 320); const c = made.getContext("2d")!;
    ball(c, 160, 160, 156, tone);
    if (step) { const g = c.createRadialGradient(160, 160, 158 * (1 - step), 160, 160, 158); for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, `rgba(0,0,0,${1 - smooth(i / 6)})`); c.globalCompositeOperation = "destination-in"; c.fillStyle = g; c.fillRect(0, 0, 320, 320); }
    sprites.set(key, made);
  }
  const R = r * 160 / 156 * (1 + step * .45);
  ctx.save(); ctx.globalAlpha *= a; ctx.drawImage(made, x - R, y - R, R * 2, R * 2); ctx.restore();
}
const seeds = random(77), CROWD = Array.from({length: 19}, (_, i) => ({a: i * 2.399963 + seeds() * .5, d: .72 + seeds() * .5, z: seeds() ** 1.3 * 1500 - 860, r: 12 + seeds() ** 2 * 44, tone: [GREEN, BLUE, STONE, GREEN, STONE][i % 5], v: .6 + seeds() * .8, late: seeds()})).sort((a, b) => a.z - b.z);
/** They drift around the middle, until all of them rush into one place. behind: for those further away than the page. */
export function swarm(front: Ctx, behind: Ctx, W: number, H: number, t: number, gather: number, target: Point, {born = 1, aim = {x: 0, y: 0}, alpha: a = 1} = {}) {
  const eye = H / 2 / .36397, scale = clamp(Math.min(W, H * 1.6) / 1400, .5, 1.4);
  for (const o of CROWD) {
    const k = into(part(gather, o.late * .3, .7 + o.late * .3)), angle = o.a + t * .045 * o.v + k * 4.4, s = eye / (eye - o.z * (1 - k)), wide = o.d * (1 - k);
    if (k === 1) continue;
    const X = mix(W / 2 + aim.x * -30 * s, target.x, k) + Math.cos(angle) * W * .5 * wide * Math.min(s, 1.25), Y = mix(H / 2 + aim.y * -20 * s, target.y, k) + Math.sin(angle) * H * .5 * wide * Math.min(s, 1.25) + Math.sin(t * .5 * o.v + o.a) * 12;
    orb(o.z > 120 ? front : behind, X, Y, o.r * scale * s * back(clamp(born * 1.8 - o.late * .8)) * mix(1, .5, k), o.tone, clamp(o.z > 0 ? (o.z - 60) / 560 : (-o.z - 260) / 1100) * (1 - k), a * (o.z > 0 ? 1 - clamp(o.z / 1400) * .55 : 1 - clamp(-o.z / 1200) * .35));
  }
}

/* A file with no end, as a road */

const words = random(9), GAP = 96, LINES = 84, LONG = LINES * GAP, BALL_AT = 960;
const PAGE = Array.from({length: 61}, (_, i) => {
  const list: {x: number; w: number; color: number; late: number}[] = [], indent = [0, 1, 1, 2, 2, 1, 0][i % 7]; let x = -1050 + indent * 190;
  if (i % 11 === 10) return list; // an empty line
  while (x < 400 + words() * 900) { const w = 70 + words() * 260; list.push({x, w, color: words() < .07 ? 3 : words() < .15 ? 2 : words() < .36 ? 0 : 1, late: words()}); x += w + 62; }
  return list;
});
const sway = (s: number) => 620 * Math.sin(s * .00046) + 170 * Math.sin(s * .0012), turning = (s: number) => .285 * Math.cos(s * .00046) + .204 * Math.cos(s * .0012);
const hill = (s: number) => 150 * Math.sin(s * .0008 + 1) + 55 * Math.sin(s * .0019), rising = (s: number) => .12 * Math.cos(s * .0008 + 1) + .1045 * Math.cos(s * .0019);
/** Lines rush towards you and past; those far away are still arriving. Gives back where the ball is on it. rise: 0 to 1 as it comes up, lift: 0 to 1 as it flies apart. */
export function road(ctx: Ctx, W: number, H: number, travel: number, {rise = 1, lift = 0, hop = 0} = {}): Round & {ground: Point; s: number} {
  const f = H / 2 / .36397, bank = turning(travel) * -.2, [bc, bs, tc, ts] = [Math.cos(bank), Math.sin(bank), Math.cos(.17), Math.sin(.17)], here = sway(travel), high = hill(travel), veer = turning(travel) * .92, climb = rising(travel) * .6;
  const at = (d: number, across: number, up: number): [number, number, number] => {
    const x = across + sway(travel + d) - here - veer * d, y = -350 + hill(travel + d) - high - climb * d + up - (1 - rise) * 1300, X = x * bc - y * bs, Y = x * bs + y * bc, D = Math.max(d * tc - Y * ts, 20), s = f / D;
    return [W / 2 + X * s, H / 2 - (Y * tc + d * ts) * s, s];
  };
  const first = Math.floor(travel / GAP), off = travel - first * GAP;
  ctx.save(); ctx.lineCap = "round";
  for (let j = LINES; j >= 0; j--) {
    const d = j * GAP - off + 170, line = PAGE[(((first + j) % 61) + 61) % 61], near = part(d, 175, 420), wave = 70 * Math.exp(-(((d - BALL_AT) / 190) ** 2)), lit = Math.abs(d - BALL_AT) < GAP * .5;
    if (!near) continue;
    const [, y1] = at(d - 17, 0, wave), [, y2] = at(d + 17, 0, wave), thick = Math.max(Math.abs(y1 - y2), .7);
    for (const w of line) {
      const landed = smooth(1 - part(d, LONG * (.36 + w.late * .2), LONG * (.62 + w.late * .38))), fly = into(clamp(lift * 1.5 - w.late * .5)), a = Math.min(near, landed) * (1 - fly);
      if (a <= .01) continue;
      const up = wave + (1 - landed) ** 2 * 1050 + fly * (900 + w.late * 1400), [ax, ay] = at(d, w.x + thick * .1, up), [bx, by] = at(d, w.x + w.w, up);
      ctx.globalAlpha = a * mix(1, .35, part(d, LONG * .25, LONG * .9)); ctx.strokeStyle = lit ? "#12a57e" : TONES[w.color]; ctx.lineWidth = thick * (lit ? 1.25 : 1);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    }
  }
  ctx.restore();
  const [gx, gy] = at(BALL_AT, 0, 70), [x, y, s] = at(BALL_AT, 0, 70 + 58 + hop);
  return {x, y, r: 58 * s, s, ground: {x: gx, y: gy}};
}
/** Its shadow on the page. */
export function shadow(ctx: Ctx, x: number, y: number, r: number, height: number, a = 1) {
  const wide = r * (1.15 + height * .7), k = a * .36 / (1 + height * 2.2); if (k <= 0) return;
  ctx.save(); ctx.translate(x, y); ctx.scale(1, .3); const g = ctx.createRadialGradient(0, 0, 0, 0, 0, wide); g.addColorStop(0, `rgba(5,48,36,${k})`); g.addColorStop(1, "rgba(5,48,36,0)");
  ctx.fillStyle = g; circle(ctx, 0, 0, wide); ctx.fill(); ctx.restore();
}

/* The dots. Every shape is N dots: x, y from about -1 to 1, size, and a colour. */


/** Rows of words. Each row: [left edge, right edge, colour, size]. */
function written(rows: [number, number, number, number?][], top: number, gap: number, seed: number, step = .0245) {
  const rnd = random(seed), spots: Spot[] = [];
  rows.forEach(([from, to, tone, size = 1], r) => {
    let word = 0, x = from;
    while (x < to) {
      if (word <= 0) { word = 2 + Math.floor(rnd() * 7); if (x > from) { x += step * .9; continue; } }
      spots.push([x, top + r * gap, .0085 * size, tone]); x += step * (size > 1.3 ? 1.25 : 1); word--;
    }
  });
  return spots;
}

const shapes: Record<Shape, (t: number, head?: number) => Spot[]> = {
  iris() {
    return Array.from({length: N}, (_, i): Spot => {
      const rings = 9, k = i % rings, j = Math.floor(i / rings), per = Math.ceil(N / rings);
      const a = (j + k * .5) / per * TAU, r = .4 + k * .052;
      return [Math.cos(a) * r, Math.sin(a) * r, .0042 + .0062 * Math.sin((k + .6) / rings * Math.PI), k % 4 === 1 ? 2 : k % 3 ? 0 : 1];
    });
  },
  text() {
    const b = [-.8, .9];
    return written([[-.92, -.1, 0, 1.9], [0, 0, 0], [-.92, .92, 1], [-.92, .86, 1], [-.92, .34, 1], [0, 0, 0], [-.92, -.36, 0, 1.45], [0, 0, 0],
      [b[0], .3, 1], [b[0], .62, 1], [b[0], .02, 1], [0, 0, 0], [-.92, .9, 1], [-.92, .5, 1]], -.6, .0925, 7);
  },
  code() {
    return written([[-.8, -.24, 3], [-.8, .06, 3], [0, 0, 0], [-.8, .02, 2, 1.1], [-.66, .5, 1], [-.66, .16, 0], [-.52, .74, 0], [-.52, .36, 3], [-.38, .6, 2], [0, 0, 0],
      [-.8, .24, 2, 1.1], [-.66, .62, 0], [-.66, .3, 0], [-.52, .8, 1]], -.6, .0925, 11);
  },
  table() {
    const rnd = random(5), spots: Spot[] = [];
    for (let row = 0; row < 9; row++) for (let col = 0; col < 5; col++) {
      const n = row ? 4 + Math.floor(rnd() * 7) : 6 + col % 3;
      for (let i = 0; i < n; i++) spots.push([-.9 + col * .385 + i * .0245, -.58 + row * .145, row ? .0082 : .0112, row ? (col === 1 ? 2 : col ? 1 : 0) : 0]);
    }
    return spots;
  },
  wave(t, head = WAVE_AT(t)) {
    const cols = 61, spots: Spot[] = [];
    for (let i = 0; i < N; i++) {
      const c = i % cols, k = Math.floor(i / cols), rows = Math.ceil(N / cols), u = c / (cols - 1) * 2 - 1;
      const loud = (.16 + .84 * Math.abs(Math.sin(u * 5.1 + 1.3) * Math.cos(u * 2.3 - .4))) * (1 - u * u * .55)
        * (.78 + .22 * Math.sin(t * 3.1 + c * .7) * Math.cos(t * 1.7 + c * .21));
      spots.push([u * .94, (k / (rows - 1) * 2 - 1) * loud * .5, .0095, u < head ? 2 : 1]);
    }
    return spots;
  },
  globe(t) {
    const spots: Spot[] = [], tilt = -.42, turn = t * .55;
    for (let i = 0; i < N; i++) {
      const y = 1 - 2 * (i + .5) / N, r = Math.sqrt(1 - y * y), a = i * 2.399963 + turn;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const y2 = y * Math.cos(tilt) - z * Math.sin(tilt), z2 = y * Math.sin(tilt) + z * Math.cos(tilt);
      spots.push([x * .62, y2 * .62, .0045 + .0062 * (z2 + 1) / 2, z2 > .25 ? 0 : 1]);
    }
    return spots;
  },
  code2d() {
    const u = 1.16 / SIDE;
    return modules.map(([x, y]): Spot => [(x - (SIDE - 1) / 2) * u, (y - (SIDE - 1) / 2) * u, u * .5, 0]);
  },
  list() { // a dotted circle, the way a folder looks from outside
    return Array.from({length: N}, (_, i): Spot => {
      const on = i % 11 === 0 && i / 11 < 38, a = (i / N) * TAU - Math.PI / 2;
      return [Math.cos(a) * .58, Math.sin(a) * .58, on ? .009 : 0, 0];
    });
  },
  point() { return Array.from({length: N}, (): Spot => [0, 0, .004, 2]); },
};
/** Where the ball is on the sound, -1 to 1. */
export const WAVE_AT = (t: number) => ((t * .11) % 1) * 1.7 - .85;

// Dots keep their place in line from left to right, so shapes flow into each other.
const still: Partial<Record<Shape, Spot[]>> = {}, orders: Partial<Record<Shape, number[]>> = {};
export function shape(name: Shape, t: number, head?: number) {
  if (name !== "wave" && name !== "globe") return still[name] ??= settle(shapes[name](0), name);
  return settle(shapes[name](t, head), name);
}
function settle(spots: Spot[], name: Shape) {
  if (!orders[name]) {
    const sorted = spots.map((_, i) => i);
    if (name !== "list" && name !== "point") sorted.sort((a, b) => (spots[a][0] + spots[a][1] * .35) - (spots[b][0] + spots[b][1] * .35));
    // Too few places: some dots share one. Too many: skip evenly.
    orders[name] = Array.from({length: N}, (_, i) => sorted[Math.floor(i * sorted.length / N)]);
  }
  return orders[name]!.map(i => spots[i]);
}
const quirk = Array.from({length: N}, (_, i) => { const r = random(i * 97 + 13); r(); return [r(), r()]; });

interface DotsLook { alpha?: number; square?: number; light?: boolean; grow?: number; boxTo?: Box; head?: number }
/** Draws the dots on their way from one shape to another. */
export function dots(ctx: Ctx, from: Shape, to: Shape, m: number, t: number, box: Box, {alpha: a = 1, square = 0, light = false, grow = 1, boxTo = box, head}: DotsLook = {}) {
  if (a <= 0) return;
  const A = shape(from, t, head), B = m > 0 ? shape(to, t, head) : A, paths = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
  for (let i = 0; i < N; i++) {
    const p = A[i], q = B[i], late = (i / N * .55 + quirk[i][0] * .45) * .42;
    const k = m <= 0 ? 0 : m >= 1 ? 1 : io(clamp((m - late) / .58));
    const x1 = box.x + p[0] * box.u, y1 = box.y + p[1] * box.u, x2 = boxTo.x + q[0] * boxTo.u, y2 = boxTo.y + q[1] * boxTo.u;
    const bend = Math.sin(k * Math.PI) * (quirk[i][1] - .35) * .34;
    const x = mix(x1, x2, k) - (y2 - y1) * bend, y = mix(y1, y2, k) + (x2 - x1) * bend;
    const r = mix(p[2] * box.u, q[2] * boxTo.u, k) * grow;
    if (r < .12) continue;
    const path = paths[k < .5 ? p[3] : q[3]];
    const s = square * k;
    if (s > .01) { const R = r * mix(1, 1.02, s); path.roundRect(x - R, y - R, R * 2, R * 2, r * (1 - s)); } // full squares, so that the code can be scanned
    else { path.moveTo(x + r, y); path.arc(x, y, r, 0, TAU); }
  }
  ctx.save(); ctx.globalAlpha *= a;
  paths.forEach((path, i) => { ctx.fillStyle = light ? "#fff" : TONES[i]; ctx.fill(path); });
  ctx.restore();
}

/** A handful of places joined by lines, drifting a little. */
const NODES = [[-.08, .03, 1.5], [-.62, -.3, 1], [-.95, .22, .8], [-.45, .42, .7], [.34, -.38, 1.1], [.55, .2, 1.25], [.98, -.18, .8], [.16, .5, .75], [-1.3, -.2, .6], [1.36, .34, .9],
  [-.2, -.52, .55], [.82, .56, .6], [-1.1, .58, .7], [1.5, -.42, .6], [-1.62, .3, .5]];
const LINKS = [[0, 1], [0, 4], [0, 5], [0, 3], [1, 2], [2, 3], [4, 5], [4, 6], [5, 6], [5, 7], [0, 7], [3, 7], [1, 8], [2, 8], [6, 9], [5, 11], [9, 11], [1, 10], [4, 10], [2, 12], [6, 13], [9, 13], [8, 14], [12, 14]];
export function net(ctx: Ctx, t: number, box: Box, grown: number, {color = "#fff"} = {}) {
  const at = NODES.map(([x, y], i): [number, number] => [box.x + (x + Math.sin(t * .4 + i * 1.7) * .018) * box.u, box.y + (y + Math.cos(t * .33 + i * 2.3) * .022) * box.u]);
  const far = (i: number) => Math.hypot(NODES[i][0] - NODES[0][0], NODES[i][1] - NODES[0][1]) / 1.75;
  ctx.strokeStyle = color; ctx.lineWidth = Math.max(1, box.u * .0024);
  for (const [i, j] of LINKS) {
    const k = smooth(part(grown, far(i) * .7, far(i) * .7 + .3));
    if (!k) continue;
    ctx.globalAlpha = .42 * k; ctx.beginPath(); ctx.moveTo(...at[i]); ctx.lineTo(mix(at[i][0], at[j][0], k), mix(at[i][1], at[j][1], k)); ctx.stroke();
    // Something on its way along the line
    const run = (t * .32 + i * .37 + j * .11) % 1;
    if (k === 1) { ctx.globalAlpha = .9 * Math.sin(run * Math.PI); ctx.fillStyle = color; circle(ctx, mix(at[i][0], at[j][0], run), mix(at[i][1], at[j][1], run), box.u * .005); ctx.fill(); }
  }
  ctx.globalAlpha = 1;
  NODES.forEach(([, , s], i) => {
    const k = i ? back(part(grown, far(i) * .7 + .2, far(i) * .7 + .45)) : 1, r = box.u * .026 * s * k;
    if (i === 0 || k <= 0) return;
    const g = ctx.createRadialGradient(...at[i], r * .5, ...at[i], r * 3);
    g.addColorStop(0, "rgba(255,255,255,.5)"); g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g; circle(ctx, ...at[i], r * 3); ctx.fill();
    ctx.fillStyle = "#fff"; circle(ctx, ...at[i], r); ctx.fill();
  });
  return at;
}

/* Big moves between scenes */

export const FOG = "#dbe2df";
const BANDS = {
  green: ["#02271d", "#0fa47c"], blue: ["#000d57", "#1f6bff"], fog: ["#8fa39c", "#cfd9d5"], paper: [PAPER, PAPER],
} as const;
export type Band = keyof typeof BANDS;

/** Everything to the right of an edge that bends out of the way of the ball. */
function beyond(edge: number, W: number, H: number, ball: Round) {
  const far = (edge - ball.x) / (H * .34), bend = Math.exp(-far * far) * (Math.tanh(far * 4) * .62 + .38) * H * .13;
  const path = new Path2D(), y = ball.y;
  path.moveTo(edge, -2);
  path.bezierCurveTo(edge, y * .5, edge + bend, y - H * .2, edge + bend, y);
  path.bezierCurveTo(edge + bend, y + H * .2, edge, y + (H - y) * .5, edge, H + 2);
  path.lineTo(W * 9, H + 2); path.lineTo(W * 9, -2); path.closePath();
  return path;
}

/** Bands of colour race past the ball, which changes colour as it goes through. k: 0 before, 1 after. */
export function bands(ctx: Ctx, W: number, H: number, k: number, list: [Band, number][], at: Round, first = GREEN) {
  if (k <= 0) return ball(ctx, at.x, at.y, at.r, first);
  const total = list.reduce((sum, [, w]) => sum + w, 0) * W;
  let edge = mix(W * 1.15, -total - W * .15, k), before = first;
  const rush = Math.sin(clamp(k) * Math.PI), look = {stretch: rush * .34}, areas: [Path2D, Tone][] = [];
  for (const [name, width] of list) {
    const area = beyond(edge, W, H, at), fill = ctx.createLinearGradient(0, 0, 0, H);
    if (edge < W * 1.3) {
      fill.addColorStop(0, BANDS[name][0]); fill.addColorStop(1, BANDS[name][1]);
      ctx.fillStyle = fill; ctx.fill(area);
    }
    before = name === "green" ? BLUE : GREEN; areas.push([area, before]);
    edge += width * W;
  }
  // Streaks behind it, longer the faster it goes
  ctx.lineCap = "round";
  for (let i = 0; i < 5; i++) {
    const y = at.y + (i - 2) * at.r * .52, long = at.r * (4 + (i * 7 % 4) * 1.6) * rush, x = at.x - at.r * (1.5 + (i * 5 % 3) * .3);
    const g = ctx.createLinearGradient(x, 0, x - long, 0); g.addColorStop(0, "rgba(255,255,255,.55)"); g.addColorStop(1, "rgba(255,255,255,0)");
    if (long < 1) continue;
    ctx.strokeStyle = g; ctx.lineWidth = Math.max(1, at.r * .035); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - long, y); ctx.stroke();
  }
  ball(ctx, at.x, at.y, at.r, first, look);
  for (const [area, tone] of areas) { ctx.save(); ctx.clip(area); ball(ctx, at.x, at.y, at.r, tone, look); ctx.restore(); }
}

/** The blades of a lens around a round hole. What is under the hole shows through. */
export function aperture(ctx: Ctx, W: number, H: number, x: number, y: number, hole: number, turn: number, a = 1) {
  if (a <= 0 || hole > Math.hypot(W, H)) return;
  const far = Math.hypot(W, H), blades = 28;
  ctx.save(); ctx.globalAlpha = a;
  const g = ctx.createRadialGradient(x, y, hole, x, y, Math.max(far * .75, hole + 1));
  g.addColorStop(0, "#aebcb6"); g.addColorStop(.35, "#c3cec9"); g.addColorStop(1, "#dfe6e3");
  ctx.fillStyle = g; ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.arc(x, y, hole, 0, TAU, true); ctx.fill("evenodd");
  ctx.strokeStyle = "#fff"; ctx.lineCap = "butt";
  const reach = hole + Math.min(W, H) * .52;
  for (const [r, w, k] of [[hole, 2.4, 1], [hole + (reach - hole) * .32, 1.2, .6], [reach, 1.8, .9]] as const) { ctx.globalAlpha = a * k; ctx.lineWidth = w; circle(ctx, x, y, r); ctx.stroke(); }
  for (let i = 0; i < blades; i++) {
    const from = i / blades * TAU + turn, to = from + .62;
    ctx.globalAlpha = a * .62; ctx.lineWidth = 1.2; ctx.beginPath();
    ctx.moveTo(x + Math.cos(from) * hole, y + Math.sin(from) * hole); ctx.lineTo(x + Math.cos(to) * reach, y + Math.sin(to) * reach); ctx.stroke();
    if (i % 2) continue;
    const next = to + .5; ctx.globalAlpha = a * .3; ctx.beginPath(); ctx.moveTo(x + Math.cos(to) * reach, y + Math.sin(to) * reach); ctx.lineTo(x + Math.cos(next) * far, y + Math.sin(next) * far); ctx.stroke();
  }
  ctx.restore();
  // Two pairs run round the rim
  for (const [k, tone] of [[0, GREEN], [.5, BLUE], [.25, GREEN], [.75, BLUE]] as const) {
    const R = k % .5 ? hole + (reach - hole) * .32 : reach, path: Path = s => [x + Math.cos(s) * R, y + Math.sin(s) * R], s = turn * 2.2 + k * TAU;
    ctx.globalAlpha = 1; trail(ctx, path, s, .5, .6 * a, {width: 2.4, color: tone.side, steps: 22}); ball(ctx, ...path(s), Math.min(W, H) * (k % .5 ? .009 : .013), tone, {alpha: a});
  }
}
