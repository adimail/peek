// The 3D viewer. three.js is large, so only pages with a model load this.
import * as THREE from "three";
import {OrbitControls} from "three/addons/controls/OrbitControls.js";
import {STLLoader} from "three/addons/loaders/STLLoader.js";
import {OBJLoader} from "three/addons/loaders/OBJLoader.js";
import {MTLLoader} from "three/addons/loaders/MTLLoader.js";
import {GLTFLoader} from "three/addons/loaders/GLTFLoader.js";
import {PLYLoader} from "three/addons/loaders/PLYLoader.js";
import {ThreeMFLoader} from "three/addons/loaders/3MFLoader.js";

const stage = document.getElementById("stage3d");
const {src, ext, name} = stage.dataset;
const info = document.getElementById("info3d");
const loader = document.getElementById("load3d"), note = loader.querySelector("span");
const fail = msg => { loader.classList.add("failed"); note.textContent = msg; };
const progress = e => {
  if (e.total) note.textContent = `Loading model ${Math.round(e.loaded / e.total * 100)}%`;
};

function plain() {
  return new THREE.MeshStandardMaterial({color: 0x8fa9c9, metalness: 0.15, roughness: 0.55,
                                         side: THREE.DoubleSide});
}

async function load() {
  if (ext === "gltf" || ext === "glb") {
    const g = await new GLTFLoader().loadAsync(src, progress);
    return {object: g.scene, clips: g.animations};
  }
  if (ext === "obj") {
    const loader = new OBJLoader();
    let colored = false;
    const text = await (await fetch(src)).text();
    const lib = text.match(/^mtllib\s+(.+)$/m);
    if (lib) {
      try {
        const base = src.slice(0, src.lastIndexOf("/") + 1);
        const m = await new MTLLoader().setPath(base).loadAsync(encodeURIComponent(lib[1].trim()));
        m.preload(); loader.setMaterials(m); colored = true;
      } catch {}
    }
    const object = loader.parse(text);
    if (!colored) object.traverse(o => { if (o.isMesh) o.material = plain(); });
    return {object};
  }
  if (ext === "3mf") return {object: await new ThreeMFLoader().loadAsync(src, progress), zUp: true};
  const geometry = await new (ext === "stl" ? STLLoader : PLYLoader)().loadAsync(src, progress);
  if (ext === "ply" && !geometry.index) {
    return {object: new THREE.Points(geometry, new THREE.PointsMaterial(
      {size: 1.5, sizeAttenuation: false, vertexColors: !!geometry.attributes.color})), zUp: true};
  }
  // STL files often store blank or wrong normals, so always work them out.
  if (ext === "stl" || !geometry.attributes.normal) geometry.computeVertexNormals();
  const material = plain();
  if (geometry.attributes.color) { material.vertexColors = true; material.color.set(0xffffff); }
  return {object: new THREE.Mesh(geometry, material), zUp: true};
}

async function main() {
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  stage.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x333a44, 1.5));
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.position.set(-1.5, 1, 0.6);
  camera.add(sun);
  scene.add(camera);

  const {object, zUp, clips} = await load();
  if (zUp) object.rotation.x = -Math.PI / 2;  // CAD and printing files point Z up
  const holder = new THREE.Group();
  holder.add(object);
  scene.add(holder);

  let box = new THREE.Box3().setFromObject(holder);
  if (box.isEmpty()) return fail("This file has no geometry to show.");
  const size = box.getSize(new THREE.Vector3());
  const radius = size.length() / 2 || 1;
  holder.position.sub(box.getCenter(new THREE.Vector3()));

  let triangles = 0;
  holder.traverse(o => {
    if (o.isMesh) triangles += (o.geometry.index || o.geometry.attributes.position).count / 3;
  });
  const n = v => +v.toPrecision(4);
  const [w, h, d] = zUp ? [size.x, size.z, size.y] : [size.x, size.y, size.z];
  info.textContent = `${n(w)} × ${n(h)} × ${n(d)} units` +
    (triangles ? ` · ${Math.round(triangles).toLocaleString()} triangles` : "");

  const grid = new THREE.GridHelper(radius * 4, 20, 0x888888, 0x888888);
  grid.material.transparent = true;
  grid.material.opacity = 0.25;
  grid.position.y = -size.y / 2;
  scene.add(grid);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.autoRotateSpeed = 3;
  const reset = () => {
    camera.near = radius / 100; camera.far = radius * 100;
    camera.position.set(1, 0.8, 1.2).normalize().multiplyScalar(radius * 2.9);
    camera.updateProjectionMatrix();
    controls.target.set(0, 0, 0);
    controls.update();
  };
  reset();

  const mixer = clips?.length ? new THREE.AnimationMixer(object) : null;
  if (mixer) mixer.clipAction(clips[0]).play();

  // Draws only when something moves. A still model costs nothing.
  const clock = new THREE.Timer();
  let queued = false, last = 0, pace = 16, ratio = Math.min(devicePixelRatio, 2);
  const ask = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  const draw = now => {
    queued = false;
    if (now - last < 200) pace += (now - last - pace) * .1;
    last = now;
    if (pace > 30 && ratio > 1) { // too much for this computer, so use fewer pixels
      ratio = Math.max(1, ratio * .75);
      pace = 16;
      renderer.setPixelRatio(ratio);
      resize();
    }
    clock.update();
    mixer?.update(clock.getDelta());
    if (controls.update() || controls.autoRotate || mixer) ask();
    renderer.render(scene, camera);
  };
  controls.addEventListener("change", ask);

  const resize = () => {
    const {clientWidth: cw, clientHeight: ch} = stage;
    renderer.setSize(cw, ch, false);
    camera.aspect = cw / ch || 1;
    camera.updateProjectionMatrix();
    ask();
  };
  new ResizeObserver(resize).observe(stage);
  resize();

  const toggle = (id, fn, on = false) => {
    const button = document.getElementById(id);
    button.classList.toggle("on", on);
    button.onclick = () => { fn(button.classList.toggle("on")); ask(); };
  };
  toggle("wire", on => holder.traverse(o => {
    for (const m of [].concat(o.material || [])) m.wireframe = on;
  }));
  toggle("grid", on => { grid.visible = on; }, true);
  toggle("spin", on => { controls.autoRotate = on; });
  document.getElementById("reset").onclick = () => { reset(); ask(); };

  stage.classList.add("ready");
}

main().catch(e => { console.error(e); fail(`Could not open ${name}: ${e.message}`); });
