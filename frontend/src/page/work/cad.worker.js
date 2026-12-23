// STEP, IGES and BREP by OpenCASCADE, the geometry kernel that FreeCAD is built on too.
import occt from "occt-import-js";
import {load, note, serve, unzip, wasm} from "./common.js";
import {Merger, bounds, outline, paint} from "./mesh.js";

const GREY = [0.56, 0.62, 0.69];
/** Black often only means that no colour was chosen, and hides the shape in any case. */
const seen = c => !c || Math.max(...c) === 0 ? GREY : c.map(v => Math.max(v, 0.07));

/** A FreeCAD file is a zip with one BREP file for each step of the design. */
async function freecad(buffer, read) {
  const files = unzip(buffer), text = async name => files[name] ? new TextDecoder().decode(await files[name]()) : "";
  const doc = await text("Document.xml"), gui = await text("GuiDocument.xml");
  const types = new Map([...doc.matchAll(/<Object type="([^"]+)" name="([^"]+)"/g)].map(m => [m[2], m[1]]));
  const bodies = [...types.values()].includes("PartDesign::Body");
  const looks = new Map([...gui.matchAll(/<ViewProvider name="([^"]+)"[\s\S]*?<\/ViewProvider>/g)].map(([all, name]) => [name, {
    hidden: /name="Visibility"[\s\S]*?<Bool value="false"/.test(all),
    color: +(all.match(/name="ShapeColor"[\s\S]*?<PropertyColor value="(\d+)"/)?.[1] ?? NaN)}]));
  const shapes = [...doc.matchAll(/<Object name="([^"]+)"[\s\S]*?<\/Object>/g)].flatMap(([all, name]) => {
    const file = all.match(/<Part[^>]* file="([^"]+\.brp)"/)?.[1], type = types.get(name) ?? "";
    // Bodies hold their steps, so showing those as well would draw everything twice.
    return file && files[file] && !looks.get(name)?.hidden && !(bodies && /^PartDesign::(?!Body)/.test(type)) && !/^Sketcher/.test(type)
      ? [{file, color: looks.get(name)?.color}] : [];
  });
  const meshes = [];
  for (const {file, color} of shapes) {
    const rgb = color >= 0 ? [24, 16, 8].map(s => (color >>> s & 255) / 255) : undefined;
    for (const mesh of read("brep", await files[file]())) meshes.push({...mesh, color: mesh.color ?? rgb});
  }
  return meshes;
}

serve(async ({src, ext, decoder}) => {
  const engine = occt({instantiateWasm: wasm(decoder), print: () => {}, printErr: () => {}});
  engine.catch(() => {}); // reported where it is awaited
  const buffer = await load(src, "Loading model");
  note("Starting the CAD engine");
  const kernel = await engine;
  note("Working out the shapes");
  const large = buffer.byteLength > 20 << 20;
  const params = {linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio",
                  linearDeflection: large ? 0.003 : 0.001, angularDeflection: large ? 0.8 : 0.4};
  const read = (kind, bytes) => {
    const result = kernel[{step: "ReadStepFile", iges: "ReadIgesFile", brep: "ReadBrepFile"}[kind]](bytes, params);
    if (!result.success) throw new Error("it is damaged, or not a CAD file");
    return result.meshes;
  };
  const kind = /^(igs|iges)$/.test(ext) ? "iges" : /^(brep|brp)$/.test(ext) ? "brep" : "step";
  const meshes = ext === "fcstd" ? await freecad(buffer, read) : read(kind, new Uint8Array(buffer));
  const all = new Merger();
  for (const mesh of meshes) {
    if (!mesh.index?.array.length) continue;
    const ranges = mesh.brep_faces?.filter(f => f.color).map(f => ({...f, rgb: paint(...seen(f.color))}));
    all.add(mesh.attributes.position.array, mesh.attributes.normal?.array, mesh.index.array, paint(...seen(mesh.color)), null, ranges);
  }
  const mesh = all.finish();
  mesh.box = bounds(mesh.position);
  const parts = meshes.length;
  return {meshes: [mesh], edges: outline(mesh), up: "z", unit: "mm", facts: parts > 1 ? [`${parts.toLocaleString()} parts`] : []};
});
