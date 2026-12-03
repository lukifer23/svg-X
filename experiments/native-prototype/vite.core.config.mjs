import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  configFile: false,
  resolve: {
    alias: {
      "./colorKernel": resolve("src/core/colorComponents.ts"),
    },
  },
  build: {
    target: "es2020",
    outDir: resolve("experiments/native-prototype/build-core"),
    emptyOutDir: true,
    minify: false,
    lib: { entry: resolve("experiments/native-prototype/core.ts"), name: "SvgxCore", formats: ["iife"], fileName: () => "core.js" },
  },
});
