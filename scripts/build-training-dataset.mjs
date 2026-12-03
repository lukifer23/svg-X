import {
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { validateSvg } from "./training-svg-validation.mjs";
import { rasterSha256, sha256 } from "./training-dataset-hashes.mjs";

const MAX_SVG_BYTES = 2 * 1024 * 1024;
const MAX_RASTER_PIXELS = 16_000_000;
const requiredText = (value) =>
  typeof value === "string" && value.trim() === value && value.length > 0;

const randomGenerator = (key) => {
  let state = Number.parseInt(sha256(key).slice(0, 8), 16);
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

const degrade = (data, width, height, key) => {
  const random = randomGenerator(key);
  const fade = 0.2 + random() * 0.7;
  const shadow = random() * 0.42;
  const noise = 1 + random() * 5;
  const flip = random() < 0.5;
  const pixels = Buffer.allocUnsafe(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const horizontal = x / Math.max(1, width - 1);
      const paper = 255 * (1 - shadow * (flip ? horizontal : 1 - horizontal));
      const grain =
        (random() + random() - 1) * noise - (random() < 0.008 ? 26 : 0);
      const offset = (y * width + x) * 3;
      for (let channel = 0; channel < 3; channel += 1)
        pixels[offset + channel] = Math.round(
          Math.max(
            0,
            Math.min(
              255,
              ((255 - (255 - data[offset + channel]) * fade) * paper) / 255 +
                grain,
            ),
          ),
        );
    }
  }
  return { pixels, fade, shadow, noise, flip };
};

const args = process.argv.slice(2);
if (args.length !== 2)
  throw new Error(
    "Usage: npm run dataset:build -- input-manifest.json new-output-directory",
  );
const [manifestPath, output] = args.map((arg) => path.resolve(arg));
const config = JSON.parse(await readFile(manifestPath, "utf8"));
const {
  seed = "svgx-v1",
  variants = 3,
  maxDimension = 768,
  items,
  notices = [],
} = config;
if (
  !requiredText(seed) ||
  !Number.isInteger(variants) ||
  variants < 1 ||
  variants > 32 ||
  !Number.isInteger(maxDimension) ||
  maxDimension < 16 ||
  maxDimension > 2048 ||
  !Array.isArray(items) ||
  !Array.isArray(notices) ||
  notices.length > 100 ||
  items.length === 0 ||
  items.length > 10_000
)
  throw new Error(
    "Invalid manifest limits (1–10000 SVGs, 1–32 variants, 16–2048 px, nonempty seed)",
  );

const manifestDirectory = await realpath(path.dirname(manifestPath));
const sourceFile = async (relative, limit, description) => {
  const source = path.resolve(manifestDirectory, relative);
  const within = path.relative(manifestDirectory, source);
  if (
    !within ||
    within === ".." ||
    within.startsWith(`..${path.sep}`) ||
    path.isAbsolute(within)
  )
    throw new Error(
      `${description} must be inside the manifest directory: ${relative}`,
    );
  const actual = await realpath(source);
  const actualWithin = path.relative(manifestDirectory, actual);
  if (
    !actualWithin ||
    actualWithin === ".." ||
    actualWithin.startsWith(`..${path.sep}`) ||
    path.isAbsolute(actualWithin)
  )
    throw new Error(
      `${description} must be inside the manifest directory: ${relative}`,
    );
  const file = await open(actual, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0 || info.size > limit)
      throw new Error(`Invalid ${description} size: ${relative}`);
    // Bound the read itself, not just the initial stat of a file that can grow.
    const chunks = [];
    let length = 0;
    while (length <= limit) {
      const chunk = Buffer.allocUnsafe(Math.min(65536, limit + 1 - length));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      length += bytesRead;
      chunks.push(chunk.subarray(0, bytesRead));
    }
    if (length > limit)
      throw new Error(`Invalid ${description} size: ${relative}`);
    return Buffer.concat(chunks, length);
  } finally {
    await file.close();
  }
};
const noticeFiles = new Map();
for (const filename of notices) {
  if (
    !requiredText(filename) ||
    path.isAbsolute(filename) ||
    path.extname(filename) !== ".txt"
  )
    throw new Error("Each license notice must be a relative .txt file");
  const name = path.basename(filename);
  if (noticeFiles.has(name))
    throw new Error(`Invalid or duplicate license notice: ${filename}`);
  noticeFiles.set(
    name,
    await sourceFile(filename, 128 * 1024, "license notice"),
  );
}
const seen = new Set();
const rasterGroups = new Map();
await mkdir(output);
for (const directory of ["input", "target", "reference"])
  await mkdir(path.join(output, directory));
const partial = path.join(output, ".manifest.jsonl.partial");
const index = await open(partial, "wx");
let written = 0;
try {
  for (const item of items) {
    if (
      !item ||
      !requiredText(item.svg) ||
      !requiredText(item.group) ||
      !requiredText(item.license) ||
      path.isAbsolute(item.svg) ||
      path.extname(item.svg).toLowerCase() !== ".svg"
    )
      throw new Error(
        "Each item needs a relative SVG path, a source family group, and an explicit license",
      );
    for (const name of ["sourceRepository", "sourceRevision", "sourceGroup"]) {
      if (
        item[name] !== undefined &&
        (!requiredText(item[name]) || item[name].length > 2048)
      )
        throw new Error(`Invalid ${name} for ${item.svg}`);
    }
    const source = path.resolve(manifestDirectory, item.svg);
    const svg = await sourceFile(item.svg, MAX_SVG_BYTES, "SVG source");
    const digest = sha256(svg);
    if (seen.has(digest)) throw new Error(`Duplicate SVG content: ${item.svg}`);
    seen.add(digest);
    validateSvg(svg.toString("utf8"), item.svg);
    const splitValue =
      Number.parseInt(sha256(`svgx-split-v1\0${item.group}`).slice(0, 8), 16) /
      2 ** 32;
    const split =
      splitValue < 0.8 ? "train" : splitValue < 0.9 ? "validation" : "test";
    const reference = `reference/${digest}.svg`;
    const target = `target/${digest}.png`;
    const {
      data,
      info: { width, height },
    } = await sharp(svg, {
      limitInputPixels: MAX_RASTER_PIXELS,
      failOn: "error",
    })
      .resize(maxDimension, maxDimension, { fit: "inside" })
      .flatten({ background: "#ffffff" })
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const targetPixelSha256 = rasterSha256(data, width, height);
    const previousGroup = rasterGroups.get(targetPixelSha256);
    if (previousGroup && previousGroup !== item.group)
      throw new Error(
        `Identical clean raster assigned to multiple groups: ${item.svg}`,
      );
    rasterGroups.set(targetPixelSha256, item.group);
    const encode = (pixels) =>
      sharp(pixels, { raw: { width, height, channels: 3 } }).png();
    await writeFile(path.join(output, reference), svg, { flag: "wx" });
    await encode(data).toFile(path.join(output, target));
    for (let variant = 0; variant < variants; variant += 1) {
      const id = `${digest}-${variant}`;
      const input = `input/${id}.png`;
      const { pixels, ...augmentation } = degrade(
        data,
        width,
        height,
        `${seed}\0${id}`,
      );
      await encode(pixels).toFile(path.join(output, input));
      const record = {
        schemaVersion: 2,
        id,
        split,
        input,
        target,
        reference,
        width,
        height,
        group: item.group,
        license: item.license,
        ...(item.sourceRepository
          ? { sourceRepository: item.sourceRepository }
          : {}),
        ...(item.sourceRevision ? { sourceRevision: item.sourceRevision } : {}),
        ...(item.sourceGroup ? { sourceGroup: item.sourceGroup } : {}),
        source: item.svg,
        sourceSha256: digest,
        targetPixelSha256,
        inputPixelSha256: rasterSha256(pixels, width, height),
        labelKind: "source-svg",
        augmentation: { version: 1, seed, variant, ...augmentation },
      };
      await index.writeFile(`${JSON.stringify(record)}\n`, "utf8");
      written += 1;
    }
  }
} finally {
  await index.close();
}
if (noticeFiles.size) {
  await mkdir(path.join(output, "notices"));
  for (const [name, contents] of noticeFiles)
    await writeFile(path.join(output, "notices", name), contents, {
      flag: "wx",
    });
}
await rename(partial, path.join(output, "manifest.jsonl"));
console.log(
  `Wrote ${written} paired examples from ${items.length} source SVGs`,
);
