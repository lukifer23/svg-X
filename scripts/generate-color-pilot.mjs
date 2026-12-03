// Generate original vector labels for a bounded, reproducible color-restoration pilot.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const [
  destination,
  countArg = "2400",
  seed = "svgx-color-pilot-v1",
  style = "v1",
] = process.argv.slice(2);
const count = Number(countArg);
if (
  !destination ||
  !Number.isInteger(count) ||
  count < 120 ||
  count > 10000 ||
  !seed ||
  !["v1", "mixed-v2"].includes(style)
)
  throw new Error(
    "Usage: node scripts/generate-color-pilot.mjs NEW_DIRECTORY [120..10000] [SEED] [v1|mixed-v2]",
  );
const root = path.resolve(destination);
await mkdir(root);
const randomFor = (key) => {
  let state = createHash("sha256").update(key).digest().readUInt32LE(0);
  return () =>
    (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
};
const items = [];
for (let i = 0; i < count; i++) {
  const family = i % 120;
  const random = randomFor(`${seed}\0${i}`);
  const num = (min, max) => Math.round(min + random() * (max - min));
  const color = () =>
    `#${[num(10, 235), num(10, 235), num(10, 235)].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  const shapes = [];
  const lineFamily = style === "mixed-v2" && family % 4 === 0;
  const paper =
    style === "mixed-v2" && family % 5 !== 0
      ? `#${[num(205, 255), num(205, 255), num(195, 255)].map((v) => v.toString(16).padStart(2, "0")).join("")}`
      : "#ffffff";
  const shapeCount = num(4, 15);
  for (let j = 0; j < shapeCount; j++) {
    const x = num(5, 112),
      y = num(5, 112),
      w = num(6, Math.max(6, 123 - x)),
      h = num(6, Math.max(6, 123 - y));
    const fill = color();
    if (lineFamily) {
      const ink = num(12, 65);
      const width = (num(4, 16) / 10).toFixed(1);
      shapes.push(
        `<path d="M${x} ${y} C${num(0, 128)} ${num(0, 128)} ${num(0, 128)} ${num(0, 128)} ${x + w} ${y + h}" fill="none" stroke="rgb(${ink},${ink},${ink})" stroke-width="${width}"/>`,
      );
      continue;
    }
    const stroke =
      random() < 0.45 ? ` stroke="${color()}" stroke-width="${num(1, 5)}"` : "";
    switch ((family + j) % 5) {
      case 0:
        shapes.push(
          `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${num(0, 8)}" fill="${fill}"${stroke}/>`,
        );
        break;
      case 1:
        shapes.push(
          `<ellipse cx="${x}" cy="${y}" rx="${Math.max(2, Math.round(w / 2))}" ry="${Math.max(2, Math.round(h / 2))}" fill="${fill}"${stroke}/>`,
        );
        break;
      case 2:
        shapes.push(
          `<path d="M${x} ${y} l${w} ${num(0, h)} l-${num(0, w)} ${h} Z" fill="${fill}"${stroke}/>`,
        );
        break;
      case 3:
        shapes.push(
          `<path d="M${x} ${y} C${num(0, 128)} ${num(0, 128)} ${num(0, 128)} ${num(0, 128)} ${x + w} ${y + h}" fill="none" stroke="${fill}" stroke-width="${num(2, 9)}" stroke-linecap="round"/>`,
        );
        break;
      default:
        shapes.push(
          `<path d="M${x} ${y} q${Math.round(w / 2)} -${num(0, h)} ${w} ${h} l-${Math.round(w / 2)} ${num(1, h)} Z" fill="${fill}"${stroke}/>`,
        );
    }
  }
  const name = `${String(i).padStart(5, "0")}.svg`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" fill="${paper}"/>${shapes.join("")}</svg>`;
  await writeFile(path.join(root, name), svg, { flag: "wx" });
  items.push({
    svg: name,
    group: `svgx-color-synth-family-${String(family).padStart(3, "0")}`,
    license: "MIT",
  });
}
await writeFile(
  path.join(root, "LICENSE.txt"),
  await readFile(new URL("../LICENSE", import.meta.url)),
  { flag: "wx" },
);
await writeFile(
  path.join(root, "manifest.json"),
  JSON.stringify(
    {
      seed,
      generator: style,
      variants: 3,
      maxDimension: 128,
      items,
      notices: ["LICENSE.txt"],
    },
    null,
    2,
  ) + "\n",
  { flag: "wx" },
);
console.log(`Generated ${count} original SVG sources in 120 split groups`);
