/* The third dimension: the dots as solid balls and cubes, the way in, and the network. Positions are in pixels of the
   stage, y down, z towards you; at z = 0 one unit is exactly one pixel, so all this lines up with the page. */
import {AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedBufferGeometry,
  LineSegments, Matrix3, Mesh, PerspectiveCamera, PlaneGeometry, Points, Scene, ShaderMaterial, Vector2, Vector3, Vector4, WebGLRenderer} from "three";
import type {Object3D} from "three";
import {N, TAU, TONES, clamp, io, mix, random, shape} from "./kit";
import type {Point, Shape} from "./kit";
import {ENDINGS} from "./timeline";

/** Where a figure is, how big one unit in it is, and how it is turned. */
export interface Pose extends Point { u: number; rx?: number; ry?: number; rz?: number }
export interface Seen extends Point { z: number; /** How much bigger or smaller it looks from here. */ s: number }
interface Dots { from: Shape; to: Shape; m: number; t: number; a: Pose; b: Pose; head?: number; grow?: number; square?: number; city?: number; flat?: number; alpha?: number; burst?: number; light?: boolean; /** The eye they are in: middle, half width, height, and how far the lids are open. */ lid?: [number, number, number, number, number, number] }

const FOV = 40, tan = Math.tan(FOV / 360 * Math.PI);
/** Rows of a rotation: first around x, then y, then z. */
function turn({rx = 0, ry = 0, rz = 0}: Pose) {
  const [a, b, c, d, e, f] = [Math.cos(rx), Math.sin(rx), Math.cos(ry), Math.sin(ry), Math.cos(rz), Math.sin(rz)];
  return [e * c, e * d * b - f * a, e * d * a + f * b, f * c, f * d * b + e * a, f * d * a - e * b, -d, c * b, c * a];
}

/* Shapes with depth: x, y, z, size, colour for each dot */
const flat = new Map<Shape, Float32Array>(), work = [new Float32Array(N * 5), new Float32Array(N * 5)];
function solid(name: Shape, t: number, head: number, into: Float32Array) {
  if (name === "wave") { // a tube as wide as the sound is loud
    for (let i = 0; i < N; i++) {
      const col = Math.floor(i / 9), n = Math.ceil(N / 9), x = col / (n - 1) * 2 - 1, a = i % 9 / 9 * TAU + col * .13 + t * .5;
      const loud = (.13 + .87 * Math.abs(Math.sin(x * 5.1 + 1.3) * Math.cos(x * 2.3 - .4))) * (1 - x * x * .55) * (.8 + .2 * Math.sin(t * 3.1 + col * .7) * Math.cos(t * 1.7 + col * .21)) * .46;
      into.set([x * .94, Math.cos(a) * loud, Math.sin(a) * loud, .0125, x < head ? 2 : 1], i * 5);
    }
    return into;
  }
  if (name === "globe") {
    for (let i = 0; i < N; i++) {
      const y = 1 - 2 * (i + .5) / N, r = Math.sqrt(1 - y * y), a = i * 2.399963 + t * .5;
      into.set([Math.cos(a) * r * .62, y * .62, Math.sin(a) * r * .62, .0118, i % 7 ? 0 : 2], i * 5);
    }
    return into;
  }
  let made = flat.get(name);
  if (!made) {
    made = new Float32Array(N * 5);
    shape(name, 0).forEach(([x, y, size, color], i) => {
      const r = Math.hypot(x, y), z = name === "iris" ? Math.sqrt(Math.max(0, 1 - r * r)) - .95 : name === "text" ? (color ? 0 : .07) : name === "code" ? [0, .03, .07, .12][color] : name === "table" && color === 2 ? .07 : 0;
      made!.set([x, y, z, size, color], i * 5);
    });
    flat.set(name, made);
  }
  return made;
}

const rnd = random(41), quirk = Float32Array.from({length: N * 4}, () => rnd());
const white = [1, 1, 1], tones = TONES.map(hex => new Color().setStyle(hex, "").toArray());

const PLACE = /* glsl */`
  uniform vec2 uView; uniform float uEye;
  vec4 onStage(vec3 p) { return projectionMatrix * viewMatrix * vec4(p.x - uView.x * .5, uView.y * .5 - p.y, p.z, 1.); }`;
const PIXEL = /* glsl */`
  uniform vec2 uView; uniform float uDpr;
  vec2 here() { return vec2(gl_FragCoord.x / uDpr, uView.y - gl_FragCoord.y / uDpr); }`;
/** The way in bends a little, and turns. */
const TUBE = /* glsl */`
  uniform float uTravel, uLong, uWide, uTime; uniform vec2 uAim;
  vec3 tube(float angle, float z, float wide) {
    float far = clamp((uEye - z) / uLong, 0., 1.), a = angle + z * .00035 + uTime * .06;
    vec2 bend = (vec2(sin(uTravel * .00023 + far * 2.6), cos(uTravel * .00031 + far * 2.1)) * .5 + uAim * .8) * far * far * uWide * 2.4;
    return vec3(uView * .5 + vec2(cos(a), sin(a)) * uWide * wide * (1. + .1 * sin(angle * 3. + z * .0016)) + bend, z);
  }
  float fade(float z) { return smoothstep(uEye - uLong, uEye - uLong * .55, z) * (1. - smoothstep(uEye - 420., uEye - 60., z)); }`;

export class Space {
  W = 1; H = 1; eye = 1;
  private renderer = new WebGLRenderer({alpha: true, antialias: true, powerPreference: "high-performance"});
  private scene = new Scene();
  private camera = new PerspectiveCamera(FOV, 1, 10, 12000);
  private shared = {uView: {value: new Vector2()}, uEye: {value: 1}, uDpr: {value: 1}, uTime: {value: 0}, uAim: {value: new Vector2()}};
  private cubes; private dust; private field; private tunnel; private web; private quality = 2;

  constructor(host: HTMLElement) {
    host.append(this.renderer.domElement);
    this.field = this.makeField(); this.dust = this.makeDust(); this.cubes = this.makeCubes(); this.tunnel = this.makeTunnel(); this.web = this.makeWeb();
    this.scene.add(this.field, this.dust, this.cubes, this.tunnel, this.web);
  }

  resize(W: number, H: number) {
    const dpr = Math.min(devicePixelRatio || 1, this.quality);
    this.W = W; this.H = H; this.eye = H / 2 / tan;
    this.renderer.setPixelRatio(dpr); this.renderer.setSize(W, H);
    this.dust.geometry.setDrawRange(0, Math.round(clamp(W * H / 4600, 80, 300)));
    this.camera.aspect = W / H; this.camera.position.z = this.eye; this.camera.updateProjectionMatrix();
    this.shared.uView.value.set(W, H); this.shared.uEye.value = this.eye; this.shared.uDpr.value = this.renderer.getPixelRatio();
  }
  /** Fewer pixels, for when the machine can't keep up. */
  ease() { if (this.quality <= 1) return false; this.quality = Math.max(1, Math.min(this.quality, devicePixelRatio) - .5); this.resize(this.W, this.H); return true; }

  /** Where a place in a figure ends up on the screen. */
  see(pose: Pose, x: number, y: number, z = 0): Seen {
    const m = turn(pose), u = pose.u, Z = u * (m[6] * x + m[7] * y + m[8] * z), s = this.eye / Math.max(this.eye - Z, 1);
    return {x: this.W / 2 + (pose.x + u * (m[0] * x + m[1] * y + m[2] * z) - this.W / 2) * s, y: this.H / 2 + (pose.y + u * (m[3] * x + m[4] * y + m[5] * z) - this.H / 2) * s, z: Z, s};
  }

  /** Nothing is on stage until a scene asks for it. */
  begin(t: number, aim: Point, scrolled: number, dust: number) {
    this.cubes.visible = this.field.visible = this.tunnel.visible = this.web.visible = false;
    this.shared.uTime.value = t; this.shared.uAim.value.set(aim.x, aim.y); this.dust.material.uniforms.uShift.value = scrolled; this.dust.material.uniforms.uMuch.value = dust; this.dust.visible = dust > 0;
  }
  /** Draws everything once, unseen, so that nothing has to be prepared in the middle of the show. */
  warm() { for (const o of this.scene.children) o.visible = true; this.render(); }
  render() { this.renderer.render(this.scene, this.camera); }

  /** The dots, on their way from one shape to another, through the air. */
  dots({from, to, m, t, a, b, head = 2, grow = 1, square = 0, city = 0, flat: plain = 0, alpha = 1, burst = 1, light = false, lid}: Dots) {
    if (alpha <= 0) return;
    const {aPos, aLook, aTone} = this.cubes.geometry.attributes, P = aPos.array, L = aLook.array, C = aTone.array;
    const A = solid(from, t, head, work[0]), B = m > 0 && to !== from ? solid(to, t, head, work[1]) : A, ma = turn(a), mb = turn(b), reach = Math.min(this.W, this.H) * .62 * burst;
    for (let i = 0; i < N; i++) {
      const j = i * 5, q = i * 4, late = (i / N * .55 + quirk[q] * .45) * .42, k = m <= 0 ? 0 : m >= 1 ? 1 : io(clamp((m - late) / .58)), air = Math.sin(k * Math.PI);
      const x1 = A[j], y1 = A[j + 1], z1 = A[j + 2], x2 = B[j], y2 = B[j + 1], z2 = B[j + 2];
      const ax = a.x + a.u * (ma[0] * x1 + ma[1] * y1 + ma[2] * z1), ay = a.y + a.u * (ma[3] * x1 + ma[4] * y1 + ma[5] * z1), az = a.u * (ma[6] * x1 + ma[7] * y1 + ma[8] * z1);
      const bx = b.x + b.u * (mb[0] * x2 + mb[1] * y2 + mb[2] * z2), by = b.y + b.u * (mb[3] * x2 + mb[4] * y2 + mb[5] * z2), bz = b.u * (mb[6] * x2 + mb[7] * y2 + mb[8] * z2);
      const spin = quirk[q + 1] * TAU + k * 2.6, wide = air * reach * (.12 + quirk[q + 2] * .5);
      P[i * 3] = mix(ax, bx, k) + Math.cos(spin) * wide; P[i * 3 + 1] = mix(ay, by, k) + Math.sin(spin) * wide * .7; P[i * 3 + 2] = mix(az, bz, k) + air * reach * (quirk[q + 3] * 1.9 - .55);
      L[q] = mix(A[j + 3] * a.u, B[j + 3] * b.u, k) * grow * (1 + air * .9); L[q + 1] = Math.max(square * k, 0); L[q + 2] = air * 5 * (quirk[q] - .5); L[q + 3] = city * (.7 + quirk[q + 1] ** 2 * 6);
      const tone = light ? white : tones[k < .5 ? A[j + 4] : B[j + 4]]; C[i * 3] = tone[0]; C[i * 3 + 1] = tone[1]; C[i * 3 + 2] = tone[2];
    }
    aPos.needsUpdate = aLook.needsUpdate = aTone.needsUpdate = true;
    const u = this.cubes.material.uniforms;
    u.uTilt.value.set(...(mb as [number, number, number, number, number, number, number, number, number])); u.uFlat.value = plain; u.uAlpha.value = alpha; u.uDeep.value = square ? 1e5 : Math.max(b.u, 1) * 1.1;
    const [x, y, w, h, up, down] = lid ?? [0, 0, 0, 0, 0, 0]; u.uLid.value.set(x, y, w, h); u.uEdges.value.set(up, down); this.cubes.visible = true;
  }

  /** A circle of deep green, with one of blue opening inside it. glow: light from the far end. */
  fill(c: Point, r: number, {inner = 0, at = c, glow = 0} = {}) {
    if (r <= 0) return;
    const u = this.field.material.uniforms;
    u.uCircle.value.set(c.x, c.y, r); u.uInner.value.set(at.x, at.y, inner); u.uGlow.value = glow; this.field.visible = true;
  }

  /** Flying in. way: 0 to 1. */
  fly(way: number, t: number, alpha: number, speed: number) {
    if (alpha <= 0) return;
    this.tunnel.visible = true;
    const u = this.tunnelLook;
    u.uTravel.value = way * 15000 + t * 170; u.uWay.value = way * 15000; u.uSolid.value = alpha; u.uStreak.value = 60 + speed * 900; u.uWide.value = Math.hypot(this.W, this.H) * .4;
    u.uLabel.value = clamp(this.W / 1300, .5, 1.15);
  }

  /** The network around the ball. grown: 0 to 1, near: how far in we have come. */
  weave(c: Point, u: number, grown: number, near: number, clip: Point & {r: number}) {
    this.web.visible = true;
    this.web.position.set(c.x - this.W / 2, this.H / 2 - c.y, 0); this.web.scale.setScalar(u * near);
    this.web.rotation.set(-this.shared.uAim.value.y * .14 + .12, this.shared.uTime.value * .05 + near * .9 + this.shared.uAim.value.x * .2, 0);
    this.webLook.uGrown.value = grown; this.webLook.uWidth.value = this.W; this.webLook.uClip.value.set(clip.x, clip.y, clip.r);
  }

  dispose() {
    this.scene.traverse((o: Object3D) => { if (o instanceof Mesh || o instanceof Points || o instanceof LineSegments) { o.geometry.dispose(); (o.material as ShaderMaterial).dispose(); } });
    this.labels.dispose(); this.renderer.dispose(); this.renderer.domElement.remove();
  }

  private makeCubes() {
    const box = new BoxGeometry(2, 2, 2, 7, 7, 7), g = new InstancedBufferGeometry();
    g.index = box.index; g.attributes.position = box.attributes.position; g.attributes.normal = box.attributes.normal; g.instanceCount = N;
    for (const [name, size] of [["aPos", 3], ["aLook", 4], ["aTone", 3]] as const) g.setAttribute(name, new InstancedBufferAttribute(new Float32Array(N * size), size).setUsage(DynamicDrawUsage));
    g.setAttribute("aAxis", new InstancedBufferAttribute(Float32Array.from({length: N * 3}, () => rnd() - .5), 3));
    const mesh = new Mesh(g, new ShaderMaterial({
      transparent: true,
      uniforms: {...this.shared, uTilt: {value: new Matrix3()}, uFlat: {value: 0}, uAlpha: {value: 1}, uDeep: {value: 1}, uLid: {value: new Vector4()}, uEdges: {value: new Vector2()}},
      vertexShader: PLACE + /* glsl */`
        attribute vec3 aPos, aTone, aAxis; attribute vec4 aLook; uniform mat3 uTilt; varying vec3 vNormal, vTone; varying float vZ; varying vec2 vFace;
        vec3 roll(vec3 p, vec3 k, float a) { return p * cos(a) + cross(k, p) * sin(a) + k * dot(k, p) * (1. - cos(a)); }
        void main() {
          vec3 round = normalize(position), p = mix(round, position, aLook.y), n = normalize(mix(round, normal, aLook.y)), axis = normalize(aAxis);
          p.z = mix(p.z, (p.z * .5 + .5) * aLook.w, aLook.y); vFace = vec2(normal.z, aLook.y);
          p = uTilt * roll(p * aLook.x, axis, aLook.z); n = uTilt * roll(n, axis, aLook.z);
          vNormal = vec3(n.x, -n.y, n.z); vTone = aTone; vZ = aPos.z; gl_Position = onStage(aPos + p);
        }`,
      fragmentShader: PIXEL + /* glsl */`
        uniform float uFlat, uAlpha, uDeep; uniform vec4 uLid; uniform vec2 uEdges; varying vec3 vNormal, vTone; varying float vZ; varying vec2 vFace;
        void main() {
          if (uLid.z > 0.) { // stay between the eyelids
            vec2 p = (here() - uLid.xy) / uLid.zw; float s = p.x / (1.14 - .14 * p.x * p.x), curve = .915 * (1. - s * s);
            if (abs(p.x) > 1. || p.y < -curve * uEdges.x || p.y > curve * uEdges.y) discard;
          }
          vec3 n = normalize(vNormal); float light = dot(n, normalize(vec3(-.55, .75, .5))) * .5 + .5;
          vec3 c = mix(vTone * .66, mix(vTone, vec3(1.), .36), light * light) + pow(max(dot(n, normalize(vec3(-.4, .6, .8))), 0.), 24.) * .32;
          c = mix(c, mix(vec3(.01, .24, .18), vec3(.2, .86, .64), light * light), vFace.y * (1. - smoothstep(.5, .9, vFace.x))); // the walls of the cubes
          c = mix(c, vec3(.957, .961, .957), clamp(-vZ / uDeep, 0., .72));
          gl_FragColor = vec4(mix(c, vTone, uFlat), uAlpha);
        }`}));
    mesh.frustumCulled = false; mesh.renderOrder = 2;
    return mesh;
  }

  /** Specks at every depth, so that moving through the page feels like moving through a room. */
  private makeDust() {
    const n = 300, g = new BufferGeometry(); g.setDrawRange(0, n);
    g.setAttribute("position", new BufferAttribute(Float32Array.from({length: n * 3}, () => rnd()), 3));
    const points = new Points(g, new ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: {...this.shared, uShift: {value: 0}, uMuch: {value: 1}},
      vertexShader: PLACE + /* glsl */`
        uniform float uShift, uDpr, uTime; uniform vec2 uAim; varying float vSoft;
        void main() {
          float z = mix(-1500., uEye * .62, position.z), s = uEye / (uEye - z), tall = uView.y * 1.25 / s;
          vec2 p = vec2((position.x - .5) * uView.x * 1.2 / s, mod(position.y * tall - uShift * .34 + sin(uTime * .2 + position.x * 40.) * 14., tall) - tall * .5) - uAim * 26.;
          vSoft = smoothstep(60., uEye * .6, z); gl_Position = onStage(vec3(uView * .5 + p, z)); gl_PointSize = mix(3.2, 6.5, fract(position.x * 91.)) * s * uDpr * (1. + vSoft * 1.6);
        }`,
      fragmentShader: /* glsl */`
        varying float vSoft; uniform float uMuch;
        void main() { float r = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(.56, .64, .61, (1. - smoothstep(mix(.8, .1, vSoft), 1., r)) * mix(.46, .11, vSoft) * uMuch); }`}));
    points.frustumCulled = false; points.renderOrder = 1;
    return points;
  }

  private makeField() {
    const mesh = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false,
      uniforms: {...this.shared, uCircle: {value: new Vector3()}, uInner: {value: new Vector3()}, uGlow: {value: 0}},
      vertexShader: "void main() { gl_Position = vec4(position.xy, 0., 1.); }",
      fragmentShader: PIXEL + /* glsl */`
        uniform vec3 uCircle, uInner; uniform float uGlow, uTime;
        float inside(vec3 c, vec2 p) { // the edge is a little liquid
          vec2 d = p - c.xy; float a = atan(d.y, d.x), r = c.z * (1. + .012 * sin(a * 5. + uTime * 1.7) + .009 * sin(a * 3. - uTime * 2.3));
          return clamp(r - length(d) + .5, 0., 1.) * step(.01, c.z);
        }
        void main() {
          vec2 p = here(); float up = clamp((p.x / uView.x + 1. - p.y / uView.y) * .5, 0., 1.), far = length((p - uView * .5) / uView.y);
          vec3 green = mix(vec3(.008, .15, .115), vec3(.05, .53, .405), up), blue = mix(vec3(.0, .035, .27), vec3(.1, .36, .95), up);
          vec3 c = mix(green, blue, inside(uInner, p)); c = mix(c, c * .62 + vec3(.55, .95, .85) * .36, exp(-far * far * 14.) * uGlow);
          c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.;
          gl_FragColor = vec4(c, inside(uCircle, p));
        }`}));
    mesh.frustumCulled = false; mesh.renderOrder = 3;
    return mesh;
  }

  private tunnelLook = {...this.shared, uTravel: {value: 0}, uWay: {value: 0}, uLong: {value: 7600}, uWide: {value: 1}, uSolid: {value: 0}, uStreak: {value: 0}, uLabel: {value: 1}, uText: {value: null as CanvasTexture | null}};
  private labels!: CanvasTexture;
  private makeTunnel() {
    const group = new Group(), look = this.tunnelLook, base = {transparent: true, depthTest: false, depthWrite: false, uniforms: look};
    const wrap = "float along(float at) { return mod(at * uLong + uTravel, uLong) - uLong + uEye; }", head = PLACE + TUBE + wrap + "uniform float uSolid;";
    const add = (o: Points | LineSegments | Mesh, order: number) => { o.frustumCulled = false; o.renderOrder = order; group.add(o); };

    const dots: number[] = [], rings: number[] = [], streaks: number[] = [], ROUND = 34, DEEP = 40;
    for (let i = 0; i < DEEP; i++) for (let j = 0; j < ROUND; j++) dots.push((j + i % 2 * .5) / ROUND * TAU, i / DEEP, rnd());
    for (let i = 0; i < 8; i++) for (let j = 0; j < 90; j++) rings.push(j / 90 * TAU, i / 8 + .012, 0, (j + 1) / 90 * TAU, i / 8 + .012, 0);
    for (let i = 0; i < 90; i++) { const a = rnd() * TAU, z = rnd(), w = .35 + rnd() * .55; streaks.push(a, z, w, a, z, -w); }
    const buffer = (list: number[]) => new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array(list), 3));

    add(new Points(buffer(dots), new ShaderMaterial({...base,
      vertexShader: head + /* glsl */`uniform float uDpr; varying float vA; varying vec3 vC;
        void main() { float z = along(position.y); vA = fade(z) * uSolid; vC = position.z > .9 ? vec3(.42, 1., .8) : position.z > .8 ? vec3(.5, .72, 1.) : vec3(1.);
          gl_Position = onStage(tube(position.x, z, 1.)); gl_PointSize = min((position.z > .8 ? 13. : 7.) * uEye / (uEye - z), 60.) * uDpr; }`,
      fragmentShader: "varying float vA; varying vec3 vC; void main() { float r = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(vC, (1. - smoothstep(.82, 1., r)) * vA * .92); }"})), 5);
    add(new LineSegments(buffer(rings), new ShaderMaterial({...base,
      vertexShader: head + "varying float vA; void main() { float z = along(position.y); vA = fade(z) * uSolid * .5; gl_Position = onStage(tube(position.x, z, 1.)); }",
      fragmentShader: "varying float vA; void main() { gl_FragColor = vec4(1., 1., 1., vA); }"})), 4);
    add(new LineSegments(buffer(streaks), new ShaderMaterial({...base,
      vertexShader: head + /* glsl */`uniform float uStreak; varying float vA;
        void main() { float z = along(position.y) - (position.z < 0. ? uStreak : 0.); vA = position.z < 0. ? 0. : fade(z) * uSolid * .7; gl_Position = onStage(tube(position.x, z, abs(position.z))); }`,
      fragmentShader: "varying float vA; void main() { gl_FragColor = vec4(.8, 1., .94, vA); }"})), 4);

    // Every kind of name there is, once
    const paper = document.createElement("canvas"), rows = ENDINGS.length; paper.width = 512; paper.height = 128 * rows;
    const ctx = paper.getContext("2d")!; ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.font = '600 92px "JetBrains Mono Variable", monospace';
    ENDINGS.forEach((text, i) => ctx.fillText(text, 256, i * 128 + 64));
    this.labels = look.uText.value = new CanvasTexture(paper); this.labels.anisotropy = 4;
    const sheet = new PlaneGeometry(2, 2), g = new InstancedBufferGeometry(); g.index = sheet.index; g.attributes.position = sheet.attributes.position; g.instanceCount = rows;
    g.setAttribute("aAt", new InstancedBufferAttribute(new Float32Array(ENDINGS.flatMap((_, i) => [i * 2.399963 + .6, (i + .5) / rows, i])), 3));
    add(new Mesh(g, new ShaderMaterial({...base,
      vertexShader: PLACE + TUBE + /* glsl */`
        attribute vec3 aAt; uniform float uSolid, uWay, uLabel; varying vec2 vUv; varying float vA;
        void main() { float z = uEye - 900. - aAt.y * 13200. + uWay; vA = z > uEye - 40. ? 0. : fade(z) * uSolid;
          vec3 p = tube(aAt.x - z * .00035 - uTime * .06, z, .46); p.xy += position.xy * vec2(1., -1.) * vec2(240., 60.) * uLabel;
          vUv = vec2(position.x * .5 + .5, 1. - (aAt.z + .5 - position.y * .5) / ${rows}.); gl_Position = z > uEye - 40. ? vec4(2., 2., 2., 1.) : onStage(p); }`,
      fragmentShader: "uniform sampler2D uText; varying vec2 vUv; varying float vA; void main() { gl_FragColor = vec4(1., 1., 1., texture2D(uText, vUv).a * vA); }"})), 6);
    return group;
  }

  private webLook = {...this.shared, uGrown: {value: 0}, uWidth: {value: 1}, uClip: {value: new Vector3()}};
  private makeWeb() {
    const nodes = [[0, 0, 0]], far = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    for (let tries = 0; nodes.length < 74 && tries < 4000; tries++) {
      const p = [(rnd() * 2 - 1) * 1.75, (rnd() * 2 - 1) * .85, (rnd() * 2 - 1) * 1.5];
      if (nodes.every(q => far(p, q) > .3)) nodes.push(p);
    }
    const links = new Map<string, [number, number]>();
    nodes.forEach((p, i) => nodes.map((_, j) => j).filter(j => j !== i).sort((a, b) => far(p, nodes[a]) - far(p, nodes[b])).slice(0, i ? 3 : 6).forEach(j => links.set([i, j].sort().join(), [i, j])));
    const group = new Group(), base = {transparent: true, depthTest: false, depthWrite: false, uniforms: this.webLook};
    const clip = PIXEL + "uniform vec3 uClip; float hold() { vec2 p = here(); if (distance(p, uClip.xy) > uClip.z) discard; return (1. - .88 * smoothstep(.6, .76, p.y / uView.y)) * mix(.12, 1., smoothstep(50., 110., p.y)); }"; // quieter behind the words
    const add = (o: Points | LineSegments) => { o.frustumCulled = false; o.renderOrder = 7; group.add(o); };
    const show = "uniform float uGrown, uEye, uDpr, uTime, uWidth; float shown(vec3 p) { return smoothstep(length(p) * .42, length(p) * .42 + .16, uGrown); } float depth(vec4 v) { return smoothstep(-uEye * 2.4, -uEye * .9, v.z) * (1. - smoothstep(-uEye * .2, -uEye * .06, v.z)); }";

    const lines = [...links.values()].flatMap(([i, j]) => [...nodes[i], ...nodes[j]]);
    const wire = new BufferGeometry(); wire.setAttribute("position", new BufferAttribute(new Float32Array(lines), 3));
    add(new LineSegments(wire, new ShaderMaterial({...base,
      vertexShader: show + "varying float vA; void main() { vec4 v = modelViewMatrix * vec4(position, 1.); vA = shown(position) * depth(v) * .55; gl_Position = projectionMatrix * v; }",
      fragmentShader: clip + "varying float vA; void main() { gl_FragColor = vec4(1., 1., 1., vA * hold()); }"})));

    const spots = new BufferGeometry(); spots.setAttribute("position", new BufferAttribute(new Float32Array(nodes.slice(1).flat()), 3));
    spots.setAttribute("aSize", new BufferAttribute(Float32Array.from(nodes.slice(1), () => .5 + rnd() ** 2 * 1.1), 1));
    add(new Points(spots, new ShaderMaterial({...base, blending: AdditiveBlending,
      vertexShader: show + /* glsl */`attribute float aSize; varying float vA;
        void main() { vec4 v = modelViewMatrix * vec4(position, 1.); vA = shown(position) * depth(v); gl_Position = projectionMatrix * v; gl_PointSize = min(aSize * mix(34., 74., smoothstep(380., 1200., uWidth)) * uEye / -v.z * (.9 + .1 * sin(uTime * 1.6 + position.x * 9.)), 300.) * uDpr; }`,
      fragmentShader: clip + "varying float vA; void main() { float r = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(1., 1., 1., ((1. - smoothstep(.22, .26, r)) + pow(max(1. - r, 0.), 2.) * .55) * vA * hold()); }"})));

    // Something on its way along every line
    const runs = [...links.values()], pulse = new BufferGeometry();
    pulse.setAttribute("position", new BufferAttribute(new Float32Array(runs.flatMap(([i]) => nodes[i])), 3)); pulse.setAttribute("aTo", new BufferAttribute(new Float32Array(runs.flatMap(([, j]) => nodes[j])), 3));
    pulse.setAttribute("aPhase", new BufferAttribute(Float32Array.from(runs, () => rnd()), 1));
    add(new Points(pulse, new ShaderMaterial({...base,
      vertexShader: show + /* glsl */`attribute vec3 aTo; attribute float aPhase; varying float vA;
        void main() { float k = fract(uTime * .28 + aPhase); vec4 v = modelViewMatrix * vec4(mix(position, aTo, k), 1.); vA = shown(aTo) * shown(position) * depth(v) * sin(k * 3.1416); gl_Position = projectionMatrix * v; gl_PointSize = 8. * uEye / -v.z * uDpr; }`,
      fragmentShader: clip + "varying float vA; void main() { float r = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(.6, 1., .86, (1. - smoothstep(.7, 1., r)) * vA * hold()); }"})));
    return group;
  }
}
