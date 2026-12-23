// Buildings: IFC files, by web-ifc.
import {IfcAPI} from "web-ifc";
import {load, note, serve} from "./common.js";
import {Merger, bounds, outline, paint} from "./mesh.js";

serve(async ({src, decoder}) => {
  const api = new IfcAPI();
  api.SetWasmPath("", true);
  const engine = api.Init(() => decoder, true);
  engine.catch(() => {});
  const buffer = await load(src, "Loading model");
  await engine;
  note("Working out the building");
  api.SetLogLevel?.(6);
  const model = api.OpenModel(new Uint8Array(buffer), {COORDINATE_TO_ORIGIN: true});
  const solid = new Merger(), glass = new Merger();
  let parts = 0;
  api.StreamAllMeshes(model, (mesh, at, total) => {
    parts++;
    if (at % 500 === 499) note(`Working out the building ${Math.round(at / total * 100)}%`);
    for (let i = 0; i < mesh.geometries.size(); i++) {
      const {color: {x, y, z, w}, geometryExpressID, flatTransformation} = mesh.geometries.get(i);
      const shape = api.GetGeometry(model, geometryExpressID);
      const both = api.GetVertexArray(shape.GetVertexData(), shape.GetVertexDataSize());
      const index = api.GetIndexArray(shape.GetIndexData(), shape.GetIndexDataSize()).slice();
      const position = new Float32Array(both.length / 2), normal = new Float32Array(both.length / 2);
      for (let a = 0, b = 0; a < both.length; a += 6, b += 3) for (let k = 0; k < 3; k++) {
        position[b + k] = both[a + k];
        normal[b + k] = both[a + 3 + k];
      }
      shape.delete();
      (w < 0.99 ? glass : solid).add(position, normal, index, paint(x, y, z), flatTransformation);
    }
  });
  api.CloseModel(model);
  const meshes = [solid.finish(), glass.finish({opacity: 0.35})].filter(m => m.index.length);
  for (const mesh of meshes) mesh.box = bounds(mesh.position);
  return {meshes, edges: solid.indices ? outline(meshes[0], 600_000) : null, up: "y", unit: "m", facts: [`${parts.toLocaleString()} elements`]};
});
