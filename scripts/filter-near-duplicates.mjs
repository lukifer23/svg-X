// Remove both endpoints of reviewed audit candidates from a generated source manifest.
import { readFile, writeFile } from "node:fs/promises";
const [input, warningsPath, output, ...extra] = process.argv.slice(2);
if (!input || !warningsPath || !output || extra.length)
  throw new Error(
    "Usage: node scripts/filter-near-duplicates.mjs INPUT_MANIFEST AUDIT_WARNINGS NEW_MANIFEST",
  );
const manifest = JSON.parse(await readFile(input, "utf8"));
const warnings = (await readFile(warningsPath, "utf8")).trim();
const excluded = new Set();
for (const line of warnings ? warnings.split("\n") : []) {
  const match =
    /^Review cross-split silhouettes ([\w./-]+\.svg) \((?:train|validation|test)\) and ([\w./-]+\.svg) \((?:train|validation|test)\), IoU \d\.\d{3}$/.exec(
      line,
    );
  if (!match)
    throw new Error("Unrecognized audit warning; manual review required");
  excluded.add(match[1]);
  excluded.add(match[2]);
}
const names = new Set(manifest.items.map((item) => item.svg));
for (const name of excluded)
  if (!names.has(name))
    throw new Error(`Audit file is not in manifest: ${name}`);
manifest.items = manifest.items.filter((item) => !excluded.has(item.svg));
manifest.excluded_near_duplicate_candidates = [...excluded].sort();
await writeFile(output, JSON.stringify(manifest, null, 2) + "\n", {
  flag: "wx",
});
console.log(
  `Excluded ${excluded.size} candidates, retained ${manifest.items.length}`,
);
