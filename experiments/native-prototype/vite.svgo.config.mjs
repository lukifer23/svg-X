import { defineConfig } from "vite";
import { resolve } from "node:path";
export default defineConfig({
  configFile: false,
  build: {
    target: "es2020",
    outDir: resolve("experiments/native-prototype/build-core/svgo"),
    emptyOutDir: true,
    minify: false,
    lib: { entry: resolve("experiments/native-prototype/svgo.ts"), name: "SvgxSvgo", formats: ["iife"], fileName: () => "svgo.js" },
  },
});
