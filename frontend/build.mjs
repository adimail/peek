// Builds everything the Python server serves into src/peek/static/app.
// The app is one bundle; pages in the preview load only the scripts they need.
import {readFile, rm, writeFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {gzipSync} from "node:zlib";
import react from "@vitejs/plugin-react";
import {build} from "vite";

const here = path => fileURLToPath(new URL(path, import.meta.url));
const outDir = here("../src/peek/static/app");
const watch = process.argv.includes("--watch") ? {} : null;

const worker = name => ({name: `${name}.worker`, input: `src/page/work/${name}.worker.js`, format: "iife", plugins: [strict]});
/** Decoders made with Emscripten write small functions as text and then run that. Pages in the
    preview forbid it, so the two places that do it get ordinary functions instead. */
const withoutEval = code => code
  .replace("let[args,invokerFnBody]=createJsInvoker(argTypes,isClassMethodFunc,returns,isAsync);args.push(invokerFnBody);var invokerFn=newFunc(Function,args)(...closureArgs);",
    `var invokerFn=function(...given){var stack=needsDestructorStack?[]:null,wired=[cppTargetFunc];if(isClassMethodFunc)wired.push(argTypes[1].toWireType(stack,this));
      for(var i=0;i<argCount-2;++i)wired.push(argTypes[i+2].toWireType(stack,given[i]));var rv=cppInvokerFunc(...wired);if(needsDestructorStack)runDestructors(stack);
      else for(var i=isClassMethodFunc?1:2;i<argTypes.length;++i)if(argTypes[i].destructorFunction!==null)argTypes[i].destructorFunction(wired[wired.length-argTypes.length+i]);
      if(returns)return argTypes[0].fromWireType(rv)};`)
  .replace("var invokerFunction=newFunc(Function,params)(...args);",
    `var invokerFunction=function(obj,func,destructorsRef,args){var list=[],at=0;for(var i=0;i<argCount;++i){list.push(types[i].readValueFromPointer(args+at));at+=types[i].argPackAdvance}
      var rv=kind===1?new func(...list):func.call(obj,...list);if(!retType.isVoid)return emval_returnValue(retType,destructorsRef,rv)};`);
const strict = {
  name: "strict",
  enforce: "pre",
  transform(code, id) {
    if (/occt-import-js\.js$/.test(id)) return withoutEval(code);
    if (/jxl_dec\.js$/.test(id)) return 'let where = "";' + code.replaceAll("import.meta.url", "where");
    // We say where the decoders are, so these need no copies of their own.
    if (/(DRACO|KTX2)Loader\.js$/.test(id)) return code.replace(/new URL\( '[^']+', import\.meta\.url \)/g, '""');
  },
};

const page = path => here(`src/page/${path}`);
const entries = [
  {name: "app", input: "src/app/main.tsx", format: "es", plugins: [react()]},
  {name: "page", input: "src/page/page.ts", format: "iife"},
  {name: "page", input: "src/page/page.css", format: "es"}, // a file of its own, so it can block painting
  {name: "viewers", input: "src/page/viewers.js", format: "iife"},
  {input: {viewer3d: page("viewer3d.js"), picture: page("picture.js"), table: page("table.js"), drawing: page("drawing.js")}, format: "es", plugins: [strict]}, // these share code and load the rest when needed
  worker("cad"), worker("ifc"), worker("geometry"), worker("picture"), worker("table"), worker("drawing"),
];

// Decoders, as they come from their makers. Kept packed: they are large, and browsers unpack them.
const modules = path => here(`node_modules/${path}`), three = "three/examples/jsm/libs/";
const packed = ["occt-import-js/dist/occt-import-js.wasm", "web-ifc/web-ifc.wasm", "laz-perf/lib/laz-perf.wasm",
  "libheif-js/libheif-wasm/libheif.wasm", "@jsquash/jxl/codec/dec/jxl_dec.wasm", "@cornerstonejs/codec-openjpeg/dist/openjpegwasm_decode.wasm",
  three + "draco/draco_decoder.wasm", three + "basis/basis_transcoder.wasm"];
const scripts = [three + "draco/draco_wasm_wrapper.js", three + "basis/basis_transcoder.js"];
const large = ["ifc.worker.js"];
const last = path => path.slice(path.lastIndexOf("/") + 1);

await rm(outDir, {recursive: true, force: true});
await Promise.all(entries.map(({name, input, format, plugins}) => build({
  root: here("."),
  configFile: false,
  base: "./",
  logLevel: "warn",
  plugins,
  build: {
    outDir,
    watch,
    emptyOutDir: false,
    target: "es2022",
    assetsInlineLimit: 0,
    modulePreload: false,
    chunkSizeWarningLimit: 8000,
    rollupOptions: {
      input: typeof input === "string" ? here(input) : input,
      output: {
        format,
        entryFileNames: name ? `${name}.js` : "[name].js",
        chunkFileNames: "part-[name].js",
        // Fixed names: every run of peek has its own URL, so nothing goes stale.
        assetFileNames: asset => asset.names[0]?.endsWith(".css") ? `${name}.css` : "[name][extname]",
      },
    },
  },
})));
for (const path of [...packed.map(modules), ...large.map(name => `${outDir}/${name}`)])
  await writeFile(`${outDir}/${last(path)}.gz`, gzipSync(await readFile(path), {level: 9}));
for (const name of large) await rm(`${outDir}/${name}`);
for (const path of scripts) await writeFile(`${outDir}/${last(path)}`, withoutEval(await readFile(modules(path), "utf8")));
