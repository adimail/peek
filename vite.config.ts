import react from "@vitejs/plugin-react";
import {defineConfig} from "vite";

// GitHub Pages serves this at adimail.github.io/peek/
export default defineConfig({base: "/peek/", plugins: [react()]});
