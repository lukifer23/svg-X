import { readdir, writeFile } from "node:fs/promises";
import { resolve, relative, sep } from "node:path";
const root = resolve("dist");
const lines = [];
async function walk(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = resolve(dir, item.name);
    if (item.isDirectory()) await walk(path);
    else if (item.isFile()) {
      const name = relative(root, path).split(sep).join("/");
      if (!/^[a-zA-Z0-9_./-]+$/.test(name)) throw new Error(`Unsafe asset name: ${name}`);
      lines.push(`    <file alias="${name}">../../../dist/${name}</file>`);
    }
  }
}
await walk(root);
await writeFile("experiments/native-prototype/build-core/lan.qrc", `<RCC><qresource prefix="/lan">\n${lines.sort().join("\n")}\n</qresource></RCC>\n`);
