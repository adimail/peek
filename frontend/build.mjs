// Builds everything the Python server serves into src/peek/static/app.
// The app is one bundle; pages in the preview load only the scripts they need.
import {rm} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import react from "@vitejs/plugin-react";
import {build} from "vite";

const here = path => fileURLToPath(new URL(path, import.meta.url));
const outDir = here("../src/peek/static/app");
const watch = process.argv.includes("--watch") ? {} : null;

const entries = [
  {name: "app", input: "src/app/main.tsx", format: "es", plugins: [react()]},
  {name: "page", input: "src/page/page.ts", format: "iife"},
  {name: "page", input: "src/page/page.css", format: "es"}, // a file of its own, so it can block painting
  {name: "viewers", input: "src/page/viewers.js", format: "iife"},
  {name: "viewer3d", input: "src/page/viewer3d.js", format: "iife"},
];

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
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: here(input),
      output: {
        format,
        entryFileNames: `${name}.js`,
        // Fixed names: every run of peek has its own URL, so nothing goes stale.
        assetFileNames: asset => asset.names[0]?.endsWith(".css") ? `${name}.css` : "[name][extname]",
      },
    },
  },
})));
