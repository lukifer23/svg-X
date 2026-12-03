import sharp from "sharp";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const icon = await sharp(
  fileURLToPath(new URL("../assets/icon.png", import.meta.url)),
).metadata();
if ((icon.width ?? 0) < 512 || (icon.height ?? 0) < 512) {
  throw new Error(
    `Packaging icon must be at least 512x512; received ${icon.width}x${icon.height}`,
  );
}

console.log(`Packaging icon: ${icon.width}x${icon.height} ${icon.format}`);

const kernel = new URL("../src/core/native/", import.meta.url);
const generated = readFileSync(
  new URL("colorComponentsWasmBytes.ts", kernel),
  "utf8",
);
const source = createHash("sha256");
for (const file of ["colorComponents.hpp", "colorComponentsWasm.cpp"]) {
  source.update(readFileSync(new URL(file, kernel)));
}
const encoded = generated.match(/^export default "([\w+/=]+)";$/m)?.[1];
const bytes = Buffer.from(encoded ?? "", "base64");
const observed = createHash("sha256").update(bytes).digest("hex");
if (
  !generated.includes(`// Source SHA-256: ${source.digest("hex")}\n`) ||
  !generated.includes(`// Wasm SHA-256: ${observed}\n`) ||
  !WebAssembly.validate(bytes)
) {
  throw new Error(
    "The embedded color kernel is invalid or stale. Run npm run build:color-kernel.",
  );
}
const allowedImports = new Set([
  "clock_time_get",
  "fd_close",
  "fd_seek",
  "fd_write",
]);
if (
  WebAssembly.Module.imports(new WebAssembly.Module(bytes)).some(
    ({ module, name, kind }) =>
      module !== "wasi_snapshot_preview1" ||
      kind !== "function" ||
      !allowedImports.has(name),
  )
)
  throw new Error(
    "The color kernel must not import additional host capabilities.",
  );
console.log(`Color kernel: ${bytes.length} verified WebAssembly bytes`);
