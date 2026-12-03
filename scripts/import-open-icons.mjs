// Import pinned local checkouts; preserve upstream files, licenses and revisions.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, open, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { rasterSha256 } from "./training-dataset-hashes.mjs";
import { validateSvg } from "./training-svg-validation.mjs";
const [output, lucide, maki, ...extra] = process.argv.slice(2);
if (!output || !lucide || !maki || extra.length)
  throw new Error(
    "Usage: node scripts/import-open-icons.mjs NEW_DIRECTORY LUCIDE_CHECKOUT MAKI_CHECKOUT",
  );
const sources = [
  {
    name: "lucide",
    checkout: path.resolve(lucide),
    url: "https://github.com/lucide-icons/lucide",
    license: "ISC",
    notice: "LICENSE",
  },
  {
    name: "maki",
    checkout: path.resolve(maki),
    url: "https://github.com/mapbox/maki",
    license: "CC0-1.0",
    notice: "LICENSE.txt",
  },
];
for (const source of sources) {
  source.revision = execFileSync(
    "git",
    ["-C", source.checkout, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  const dirty = execFileSync(
    "git",
    ["-C", source.checkout, "status", "--porcelain"],
    { encoding: "utf8" },
  ).trim();
  if (!/^[a-f0-9]{40}$/.test(source.revision) || dirty)
    throw new Error(`Checkout must be clean and pinned: ${source.name}`);
}
const root = path.resolve(output);
await mkdir(root);
const items = [],
  seen = new Set(),
  rasters = new Map(),
  skipped = [];
let duplicateFiles = 0;
for (const source of sources) {
  const directory = path.join(source.checkout, "icons");
  await mkdir(path.join(root, source.name));
  await writeFile(
    path.join(root, `${source.name}-LICENSE.txt`),
    await readFile(path.join(source.checkout, source.notice)),
    { flag: "wx" },
  );
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((e) => e.isFile() && /^[A-Za-z0-9-]+\.svg$/.test(e.name))
    .map((e) => e.name)
    .sort();
  for (const name of files) {
    const handle = await open(path.join(directory, name), "r");
    let data;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size < 1 || info.size > 2 * 1024 * 1024)
        throw new Error(`Invalid SVG source size: ${name}`);
      const buffer = Buffer.allocUnsafe(info.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          length,
          buffer.length - length,
          null,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== info.size)
        throw new Error(`SVG source changed during read: ${name}`);
      data = buffer.subarray(0, length);
    } finally {
      await handle.close();
    }
    const hash = createHash("sha256").update(data).digest("hex");
    if (seen.has(hash)) {
      duplicateFiles++;
      skipped.push({
        source: `${source.name}/${name}`,
        reason: "identical source bytes",
      });
      continue;
    }
    seen.add(hash);
    validateSvg(data.toString("utf8"), `${source.name}/${name}`);
    const { data: pixels, info } = await sharp(data, {
      limitInputPixels: 16000000,
      failOn: "error",
    })
      .resize(128, 128, { fit: "inside" })
      .flatten({ background: "#ffffff" })
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const rasterHash = rasterSha256(pixels, info.width, info.height);
    if (rasters.has(rasterHash)) {
      skipped.push({
        source: `${source.name}/${name}`,
        reason: "identical rendered pixels",
        identicalTo: rasters.get(rasterHash),
      });
      continue;
    }
    rasters.set(rasterHash, `${source.name}/${name}`);
    await writeFile(path.join(root, source.name, name), data, { flag: "wx" });
    const family = name
      .replace(/\.svg$/, "")
      .replace(
        /(?:-(?:left|right|up|down|off|on|small|large|plus|minus|filled|outline))+$/g,
        "",
      );
    items.push({
      svg: `${source.name}/${name}`,
      group: `${source.name}:${family}`,
      license: source.license,
      sourceRepository: source.url,
      sourceRevision: source.revision,
    });
  }
}
if (items.length > 10000) throw new Error("Too many items for dataset builder");
await writeFile(
  path.join(root, "manifest.json"),
  JSON.stringify(
    {
      seed: "svgx-open-icons-v1",
      variants: 3,
      maxDimension: 128,
      notices: sources.map((s) => `${s.name}-LICENSE.txt`),
      items,
      skipped,
    },
    null,
    2,
  ) + "\n",
  { flag: "wx" },
);
console.log(
  JSON.stringify({
    sources: sources.map(({ name, url, revision, license }) => ({
      name,
      url,
      revision,
      license,
    })),
    items: items.length,
    exactDuplicatesSkipped: duplicateFiles,
    identicalRastersSkipped: skipped.length - duplicateFiles,
  }),
);
