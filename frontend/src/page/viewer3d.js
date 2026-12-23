// The 3D viewer. Pages with a model load it, and it loads only what their format needs.
import * as THREE from "three";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {asset, work} from "./work.js";

const stage = document.getElementById("stage3d");
const {src, ext, name} = stage.dataset;
const info = document.getElementById("info3d");
const loader = document.getElementById("load3d"), note = loader.querySelector("span");
const tools = stage.querySelector(".tools");
const say = text => { note.textContent = text; };
const fail = text => { loader.classList.add("failed"); say(text); };
const progress = e => { if (e.total) say(`Loading model ${Math.round(e.loaded / e.total * 100)}%`); };

/* ---- Reading files ---- */

// These come back from a background worker as plain arrays.
const IN_WORKER = {cad: "step stp p21 iges igs brep brp fcstd", ifc: "ifc",
  geometry: "stl ply obj off xyz pts asc splat las laz vtk pcd gcode gco g nc cnc ngc tap pdb ent mol sdf cif mmcif"};
const DECODERS = {cad: "occt-import-js.wasm", ifc: "web-ifc.wasm", geometry: "laz-perf.wasm"};
const plain = (more = {}) => new THREE.MeshStandardMaterial({color: 0x8fa9c9, metalness: 0.12, roughness: 0.55, side: THREE.DoubleSide, ...more});

async function fromWorker(kind) {
  const {result: model, stop} = await work(kind, {src, ext, decoder: asset(DECODERS[kind])}, say);
  stop();
  const object = new THREE.Group(), materials = await library(model.materials);
  for (const mesh of model.meshes) object.add(build(mesh, materials));
  if (model.edges) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(model.edges, 3));
    [g.boundingBox, g.boundingSphere] = [object.children[0].geometry.boundingBox, object.children[0].geometry.boundingSphere];
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({color: 0x10181b, transparent: true, opacity: 0.55}));
    lines.name = "edges";
    object.add(lines);
  }
  return {object, ...model};
}

async function library(file) {
  if (!file) return null;
  try {
    const {MTLLoader} = await import("three/addons/loaders/MTLLoader.js");
    const found = await new MTLLoader().setPath(src.slice(0, src.lastIndexOf("/") + 1)).loadAsync(file.split(/[\\/]/).map(encodeURIComponent).join("/"));
    found.preload();
    return found;
  } catch { return null; } // often the file with the materials was not sent along
}

function build(mesh, materials) {
  const g = new THREE.BufferGeometry(), [a, b, c, x, y, z] = mesh.box;
  g.setAttribute("position", new THREE.BufferAttribute(mesh.position, 3));
  if (mesh.normal) g.setAttribute("normal", new THREE.BufferAttribute(mesh.normal, 3));
  if (mesh.uv) g.setAttribute("uv", new THREE.BufferAttribute(mesh.uv, 2));
  if (mesh.index) g.setIndex(new THREE.BufferAttribute(mesh.index, 1));
  if (mesh.color) {
    const size = mesh.color.length / (mesh.position.length / 3);
    g.setAttribute("color", new THREE.BufferAttribute(mesh.color, size, !(mesh.color instanceof Float32Array)));
  }
  for (const {start, count, materialIndex} of mesh.groups ?? []) g.addGroup(start, count, materialIndex);
  g.boundingBox = new THREE.Box3(new THREE.Vector3(a, b, c), new THREE.Vector3(x, y, z));
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
  const colored = mesh.color ? {vertexColors: true, color: 0xffffff} : {};
  if (mesh.size) return balls(mesh, g);
  if (mesh.points) return new THREE.Points(g, new THREE.PointsMaterial({color: 0x5d86ad, size: mesh.position.length < 30_000 ? 4 : 2, sizeAttenuation: false, ...colored}));
  if (mesh.lines) return new THREE.LineSegments(g, new THREE.LineBasicMaterial({color: 0x5d86ad, ...colored}));
  const look = name => materials?.materials[name] ?? plain({...colored, flatShading: !!mesh.flat, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    ...(mesh.opacity ? {transparent: true, opacity: mesh.opacity, depthWrite: false} : {})});
  return new THREE.Mesh(g, mesh.groups?.length ? mesh.names.map(look) : look(mesh.names?.[0]));
}

/** A molecule: one ball for each atom and one stick for each bond, all drawn in two goes. */
function balls({position, color, size, bonds}, g) {
  const group = new THREE.Group(), many = size.length > 4000, m = new THREE.Matrix4(), tint = new THREE.Color();
  const atoms = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, many ? 1 : 3), new THREE.MeshStandardMaterial({roughness: 0.4}), size.length);
  const at = i => new THREE.Vector3().fromArray(position, i * 3), shade = i => tint.setRGB(color[i * 4] / 255, color[i * 4 + 1] / 255, color[i * 4 + 2] / 255);
  for (let i = 0; i < size.length; i++) {
    atoms.setMatrixAt(i, m.makeScale(size[i], size[i], size[i]).setPosition(at(i)));
    atoms.setColorAt(i, shade(i));
  }
  const sticks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.1, 0.1, 1, many ? 5 : 12, 1, true), new THREE.MeshStandardMaterial({roughness: 0.5}), bonds.length);
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < bonds.length; i++) { // each half in the colour of its atom
    const from = at(bonds[i]), way = at(bonds[i ^ 1]).sub(from).multiplyScalar(0.5), length = way.length();
    sticks.setMatrixAt(i, m.compose(from.addScaledVector(way, 0.5), new THREE.Quaternion().setFromUnitVectors(up, way.normalize()), new THREE.Vector3(1, length, 1)));
    sticks.setColorAt(i, shade(bonds[i]));
  }
  g.dispose();
  return group.add(atoms, sticks);
}

// These carry textures, bones and materials, and need the page to put them together.
const get = async (file, Loader) => (await file)[Loader];
const SCENES = {
  async gltf(renderer) {
    const [{GLTFLoader}, {DRACOLoader}, {KTX2Loader}, {MeshoptDecoder}] = await Promise.all([import("three/addons/loaders/GLTFLoader.js"),
      import("three/addons/loaders/DRACOLoader.js"), import("three/addons/loaders/KTX2Loader.js"), import("three/addons/libs/meshopt_decoder.module.js")]);
    const g = await new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath(asset("./"))).setMeshoptDecoder(MeshoptDecoder)
      .setKTX2Loader(new KTX2Loader().setTranscoderPath(asset("./")).detectSupport(renderer)).loadAsync(src, progress);
    return {object: g.scene, clips: g.animations, up: "y", unit: "m", shiny: true};
  },
  async fbx() {
    const object = await new (await get(import("three/addons/loaders/FBXLoader.js"), "FBXLoader"))().loadAsync(src, progress);
    return {object, clips: object.animations, up: "y"};
  },
  async dae() {
    const {scene, animations} = await new (await get(import("three/addons/loaders/ColladaLoader.js"), "ColladaLoader"))().loadAsync(src, progress);
    return {object: new THREE.Group().add(scene), clips: scene.animations ?? animations, up: "y"};
  },
  async kmz() { return {object: new THREE.Group().add((await new (await get(import("three/addons/loaders/KMZLoader.js"), "KMZLoader"))().loadAsync(src, progress)).scene), up: "y"}; },
  async "3ds"() { return {object: await new (await get(import("three/addons/loaders/TDSLoader.js"), "TDSLoader"))().setResourcePath(src.slice(0, src.lastIndexOf("/") + 1)).loadAsync(src, progress), up: "z"}; },
  async "3mf"() { return {object: await new (await get(import("three/addons/loaders/3MFLoader.js"), "ThreeMFLoader"))().loadAsync(src, progress), up: "z", unit: "mm"}; },
  async amf() { return {object: await new (await get(import("three/addons/loaders/AMFLoader.js"), "AMFLoader"))().loadAsync(src, progress), up: "z", unit: "mm"}; },
  async wrl() { return {object: await new (await get(import("three/addons/loaders/VRMLLoader.js"), "VRMLLoader"))().loadAsync(src, progress), up: "y"}; },
  async lwo() {
    const {meshes} = await new (await get(import("three/addons/loaders/LWOLoader.js"), "LWOLoader"))().loadAsync(src, progress);
    return {object: new THREE.Group().add(...meshes), up: "y"};
  },
  async usd() {
    const object = await new (await get(import("three/addons/loaders/USDLoader.js"), "USDLoader"))().loadAsync(src, progress);
    return {object, clips: object.animations, up: "y", unit: "m", shiny: true};
  },
  async vox() {
    const {scene} = await new (await get(import("three/addons/loaders/VOXLoader.js"), "VOXLoader"))().loadAsync(src, progress);
    return {object: new THREE.Group().add(scene), up: "y", unit: "voxels"};
  },
  async drc() {
    const {DRACOLoader} = await import("three/addons/loaders/DRACOLoader.js");
    const g = await new DRACOLoader().setDecoderPath(asset("./")).loadAsync(src, progress);
    if (!g.attributes.normal) g.computeVertexNormals();
    return {object: new THREE.Mesh(g, plain(g.attributes.color ? {vertexColors: true, color: 0xffffff} : {})), up: "y"};
  },
  async vtp() {
    const g = await new (await get(import("three/addons/loaders/VTKLoader.js"), "VTKLoader"))().loadAsync(src, progress);
    if (!g.attributes.normal) g.computeVertexNormals();
    return {object: new THREE.Mesh(g, plain()), up: "z"};
  },
  async bvh() {
    const {skeleton, clip} = await new (await get(import("three/addons/loaders/BVHLoader.js"), "BVHLoader"))().loadAsync(src, progress);
    const root = skeleton.bones[0], group = new THREE.Group().add(root, new THREE.SkeletonHelper(root));
    return {object: group, clips: [clip], root, up: "y"};
  },
};
const SAME = {glb: "gltf", vrml: "wrl", usdz: "usd", usda: "usd", usdc: "usd"};

function load(renderer) {
  const kind = Object.keys(IN_WORKER).find(k => IN_WORKER[k].split(" ").includes(ext));
  return kind ? fromWorker(kind) : SCENES[SAME[ext] ?? ext](renderer);
}

/** Makes the best of a scene: no sky around it, no black where a picture is missing. */
function tidy(object, manager) {
  const sky = [];
  object.traverse(o => { if (o.isMesh && [].concat(o.material).every(m => m.side === THREE.BackSide && !m.depthTest)) sky.push(o); });
  for (const o of sky) o.removeFromParent();
  const mend = () => object.traverse(o => {
    for (const m of [].concat(o.material ?? [])) {
      if (m.map && !m.map.isCompressedTexture && !(m.map.image?.width || m.map.image?.data || m.map.image?.length)) { m.map = null; m.needsUpdate = true; }
      if (o.isMesh && !m.map && !m.vertexColors && (m.color?.getHex() === 0xffffff || m.color?.getHex() === 0) && !m.metalness) m.color.set(0x8fa9c9);
    }
  });
  // All pictures have come, or failed to.
  return new Promise(done => { manager.onLoad = () => { mend(); done(); redraw(); }; manager.itemStart("scene"); manager.itemEnd("scene"); setTimeout(done, 1500); });
}
let redraw = () => {};

/* ---- Showing them ---- */

async function main() {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({antialias: true, alpha: true}); }
  catch { return fail("This browser has 3D graphics (WebGL) switched off."); }
  const canvas = renderer.domElement;
  stage.prepend(canvas);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
  const {object, up, clips, root, shiny, unit, facts = [], layers} = await load(renderer);
  if (!shiny) await tidy(object, THREE.DefaultLoadingManager);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x333a44, shiny ? 0.6 : 1.5));
  const sun = new THREE.DirectionalLight(0xffffff, shiny ? 1.6 : 2.4);
  sun.position.set(-1.5, 1, 0.6);
  camera.add(sun);
  scene.add(camera);
  if (shiny) { // metal shows what is around it, so it needs a room
    const {RoomEnvironment} = await import("three/addons/environments/RoomEnvironment.js"), maker = new THREE.PMREMGenerator(renderer);
    scene.environment = maker.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.8;
    maker.dispose();
  }

  if (up === "z") object.rotation.x = -Math.PI / 2; // CAD and printing files point Z up
  if (up === "-y") object.rotation.x = Math.PI;
  const holder = new THREE.Group().add(object);
  scene.add(holder);
  const mixer = clips?.length ? new THREE.AnimationMixer(root ?? object) : null;
  if (mixer) { mixer.clipAction(clips[0]).play(); mixer.update(0); }
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(holder);
  if (box.isEmpty() || !Number.isFinite(box.min.x + box.max.x)) return fail("This file has no geometry to show.");
  const size = box.getSize(new THREE.Vector3()), radius = size.length() / 2 || 1;
  holder.position.sub(box.getCenter(new THREE.Vector3()));

  let triangles = 0, points = 0;
  holder.traverse(o => {
    const g = o.geometry, count = g && (g.index || g.attributes.position)?.count || 0;
    if (o.isMesh && !o.isInstancedMesh) triangles += count / 3;
    if (o.isPoints) points += count;
  });
  const n = v => +v.toPrecision(4), [w, h, d] = up === "z" ? [size.x, size.z, size.y] : [size.x, size.y, size.z];
  info.textContent = [`${n(w)} × ${n(h)} × ${n(d)} ${unit || "units"}`, ...facts, triangles ? `${Math.round(triangles).toLocaleString()} triangles` : "",
    points && !facts.length ? `${points.toLocaleString()} points` : ""].filter(Boolean).join(" · ");

  const grid = new THREE.GridHelper(radius * 4, 20, 0x888888, 0x888888);
  grid.material.transparent = true;
  grid.material.opacity = 0.25;
  grid.position.y = -size.y / 2;
  scene.add(grid);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.autoRotateSpeed = 3;
  controls.zoomToCursor = true;
  const reset = () => {
    camera.near = radius / 200; camera.far = radius * 100;
    camera.position.set(1, 0.8, 1.2).normalize().multiplyScalar(radius * 2.9 / Math.min(1, Math.max(0.3, stage.clientWidth / stage.clientHeight || 1))); // further away in a narrow window
    camera.updateProjectionMatrix();
    controls.target.set(0, 0, 0);
    controls.update();
  };
  reset();

  // Draws only when something moves. A still model costs nothing. When this computer
  // cannot keep up, moving pictures get fewer pixels, and a sharp one follows at rest.
  const clock = new THREE.Timer(), full = Math.min(devicePixelRatio, 2);
  let queued = false, last = 0, pace = 16, quality = 1, drawn = 0, rest = 0, playing = !!mixer;
  const sharpness = ratio => { if (ratio !== drawn) { drawn = ratio; renderer.setPixelRatio(ratio); } };
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  const draw = now => {
    queued = false;
    if (now - last < 250) pace += (now - last - pace) * 0.12;
    last = now;
    if (pace > 26 && full * quality > 0.6) { quality *= 0.75; pace = 16; }
    sharpness(full * quality);
    clock.update();
    if (playing) mixer.update(clock.getDelta());
    if (controls.update() || controls.autoRotate || playing) ask();
    renderer.render(scene, camera);
    clearTimeout(rest);
    if (quality < 1) rest = setTimeout(() => { if (!queued) { sharpness(full); renderer.render(scene, camera); } }, 160);
  };
  controls.addEventListener("change", ask);
  redraw = ask;
  const resize = () => {
    const {clientWidth: cw, clientHeight: ch} = stage;
    renderer.setSize(cw, ch, false);
    camera.aspect = cw / ch || 1;
    camera.updateProjectionMatrix();
    ask();
  };
  sharpness(full);
  new ResizeObserver(resize).observe(stage);
  canvas.addEventListener("webglcontextlost", e => { e.preventDefault(); stage.classList.remove("ready"); fail("The graphics card ran out of memory for this model."); });

  const toggle = (button, fn, on = false) => {
    button.classList.toggle("on", on);
    button.onclick = () => { fn(button.classList.toggle("on")); ask(); };
  };
  const add = (text, fn, on) => { const b = document.createElement("button"); b.textContent = text; tools.prepend(b); toggle(b, fn, on); };
  const $ = id => document.getElementById(id);
  const edges = object.getObjectByName("edges");
  if (edges) add("Edges", on => { edges.visible = on; }, true);
  if (mixer) add("Play", on => { playing = on; }, true);
  if (triangles) toggle($("wire"), on => holder.traverse(o => { if (o.isMesh) for (const m of [].concat(o.material)) m.wireframe = on; }));
  else $("wire").remove();
  toggle($("grid"), on => { grid.visible = on; }, true);
  toggle($("spin"), on => { controls.autoRotate = on; });
  $("reset").onclick = () => { reset(); ask(); };
  if (layers?.length > 1) { // of a 3D print: how far up to show
    const range = Object.assign(document.createElement("input"), {type: "range", min: 1, max: layers.length, value: layers.length, title: "Layers"});
    range.ariaLabel = "Layers";
    range.oninput = () => { object.children[0].geometry.setDrawRange(0, layers[+range.value] ?? Infinity); range.title = `Layer ${range.value} of ${layers.length}`; ask(); };
    tools.prepend(range);
  }

  resize();
  await renderer.compileAsync(scene, camera); // so the first frame does not stall
  ask();
  stage.classList.add("ready");
}

main().catch(e => { console.error(e); fail(`Could not open ${name}: ${e?.message ?? e?.error ?? e}`); });
