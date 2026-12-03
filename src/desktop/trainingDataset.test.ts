import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import qualification from "../../tests/fixtures/qualification/references.json";
import sharp from "sharp";
import { expect, test } from "vitest";

const run = promisify(execFile);
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="40"><path d="M5 21 Q20 3 40 22 M6 26 Q21 9 41 27" fill="none" stroke="black" stroke-width="2"/></svg>';
const item = {
  svg: "original.svg",
  group: "loop-artwork",
  license: "CC0-1.0",
  sourceRepository: "https://example.org/vectors",
  sourceRevision: "pinned-revision",
};
const build = (manifest: string, output: string) =>
  run(process.execPath, [
    "scripts/build-training-dataset.mjs",
    manifest,
    output,
  ]);

test("generates reproducible original color-vector source families with a license notice", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "svgx-color-source-"));
  try {
    const left = path.join(root, "left");
    const right = path.join(root, "right");
    for (const output of [left, right])
      await run(process.execPath, [
        "scripts/generate-color-pilot.mjs",
        output,
        "120",
        "test-seed",
        "mixed-v2",
      ]);
    const leftManifest = await readFile(
      path.join(left, "manifest.json"),
      "utf8",
    );
    expect(await readFile(path.join(right, "manifest.json"), "utf8")).toBe(
      leftManifest,
    );
    const manifest = JSON.parse(leftManifest);
    expect(manifest.items).toHaveLength(120);
    expect(
      new Set(manifest.items.map((entry: { group: string }) => entry.group))
        .size,
    ).toBe(120);
    expect(manifest.notices).toEqual(["LICENSE.txt"]);
    expect(await readFile(path.join(left, "00000.svg"), "utf8")).toBe(
      await readFile(path.join(right, "00000.svg"), "utf8"),
    );
    expect(await readFile(path.join(left, "LICENSE.txt"), "utf8")).toBe(
      await readFile("LICENSE", "utf8"),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("imports pinned licensed sources and skips visually identical SVGs", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "svgx-import-icons-"));
  try {
    const checkouts = [path.join(root, "lucide"), path.join(root, "maki")];
    for (const [index, checkout] of checkouts.entries()) {
      await mkdir(path.join(checkout, "icons"), { recursive: true });
      await writeFile(
        path.join(checkout, "icons", index ? "copy.svg" : "original.svg"),
        index ? svg.replace("<path", "<!-- same image --><path") : svg,
      );
      await writeFile(
        path.join(checkout, index ? "LICENSE.txt" : "LICENSE"),
        "test license\n",
      );
      await run("git", ["-C", checkout, "init", "-q"]);
      await run("git", ["-C", checkout, "add", "."]);
      await run("git", [
        "-C",
        checkout,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-qm",
        "fixture",
      ]);
    }
    const output = path.join(root, "imported");
    await run(process.execPath, [
      "scripts/import-open-icons.mjs",
      output,
      ...checkouts,
    ]);
    const manifest = JSON.parse(
      await readFile(path.join(output, "manifest.json"), "utf8"),
    );
    expect(manifest.items).toHaveLength(1);
    expect(manifest.skipped).toEqual([
      expect.objectContaining({ reason: "identical rendered pixels" }),
    ]);
    expect(manifest.items[0].sourceRevision).toMatch(/^[0-9a-f]{40}$/);
    expect(manifest.notices).toEqual([
      "lucide-LICENSE.txt",
      "maki-LICENSE.txt",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("groups transitive similarity matches without dropping source provenance", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "svgx-group-icons-"));
  try {
    const manifest = path.join(root, "manifest.json");
    const graph = path.join(root, "graph.json");
    const output = path.join(root, "grouped.json");
    await writeFile(
      manifest,
      JSON.stringify({
        items: [
          { svg: "a.svg", group: "family-a", license: "MIT" },
          { svg: "b.svg", group: "family-b", license: "ISC" },
          { svg: "c.svg", group: "family-c", license: "CC0-1.0" },
          { svg: "d.svg", group: "family-d", license: "MIT" },
        ],
      }),
    );
    await writeFile(
      graph,
      JSON.stringify({
        threshold: 0.82,
        edges: [
          ["a.svg", "b.svg", 0.9],
          ["b.svg", "c.svg", 0.85],
        ],
      }),
    );
    await run(process.execPath, [
      "scripts/group-similar-sources.mjs",
      manifest,
      graph,
      output,
    ]);
    const grouped = JSON.parse(await readFile(output, "utf8"));
    expect(
      grouped.items.map((entry: { group: string }) => entry.group),
    ).toEqual(["family-a", "family-a", "family-a", "family-d"]);
    expect(grouped.items[1]).toMatchObject({
      sourceGroup: "family-b",
      license: "ISC",
    });
    expect(grouped.grouping).toMatchObject({ groupCount: 2, largestGroup: 3 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("restoration pilot rejects a qualification document before starting training", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "svgx-reserved-scan-"));
  try {
    const reviewed = path.join(directory, "reviewed.json");
    const source = new URL(qualification[0].source);
    source.hostname = source.hostname.replace(/^www\./, "");
    source.searchParams.set("sp", "1");
    await writeFile(
      reviewed,
      JSON.stringify({ scans: [{ source: source.href }] }),
    );
    await expect(
      run(process.execPath, [
        "scripts/run-restoration-pilot.mjs",
        path.join(directory, "run"),
        "cpu",
        reviewed,
      ]),
    ).rejects.toThrow(/Reserved archival qualification source/);
    const scan = await readFile(
      path.resolve(
        "tests/fixtures/qualification",
        `${qualification[0].id}.jpg`,
      ),
    );
    await writeFile(
      reviewed,
      JSON.stringify({
        scans: [
          {
            source: "https://example.org/renamed-scan",
            sourceSha256: createHash("sha256").update(scan).digest("hex"),
          },
        ],
      }),
    );
    await expect(
      run(process.execPath, [
        "scripts/run-restoration-pilot.mjs",
        path.join(directory, "run"),
        "cpu",
        reviewed,
      ]),
    ).rejects.toThrow(/Reserved archival qualification source/);
    await expect(
      run(process.execPath, [
        "scripts/run-restoration-pilot.mjs",
        path.join(directory, "run"),
        "cpu",
        "examples/training-data/real-scans/faint-manifest.json",
        reviewed,
      ]),
    ).rejects.toThrow(/Reserved archival qualification source/);
    expect(await readdir(directory)).toEqual(["reviewed.json"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("exports repeatable source-aligned training pairs using the real CLI", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "svgx-dataset-"));
  try {
    const manifest = path.join(root, "source.json");
    await writeFile(path.join(root, item.svg), svg);
    await writeFile(
      manifest,
      JSON.stringify({
        seed: "regression-v1",
        variants: 2,
        maxDimension: 48,
        items: [item],
      }),
    );
    const left = path.join(root, "left");
    const right = path.join(root, "right");
    await build(manifest, left);
    await build(manifest, right);
    const index = await readFile(path.join(left, "manifest.jsonl"), "utf8");
    expect(await readFile(path.join(right, "manifest.jsonl"), "utf8")).toBe(
      index,
    );
    const records = index
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      labelKind: "source-svg",
      schemaVersion: 2,
      group: item.group,
      license: item.license,
      sourceRepository: item.sourceRepository,
      sourceRevision: item.sourceRevision,
      width: 48,
      height: 40,
    });
    expect(records[0].split).toBe(records[1].split);
    expect(records[0].target).toBe(records[1].target);
    expect(records[0].inputPixelSha256).toMatch(/^[a-f0-9]{64}$/);
    for (const { input, target, reference } of records) {
      const data = await readFile(path.join(left, input));
      expect(data.equals(await readFile(path.join(right, input)))).toBe(true);
      expect(data.equals(await readFile(path.join(left, target)))).toBe(false);
      expect(await sharp(data).metadata()).toMatchObject({
        width: 48,
        height: 40,
      });
      expect(await readFile(path.join(left, reference), "utf8")).toBe(svg);
    }
    await expect(build(manifest, left)).rejects.toThrow(/EEXIST/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

test("rejects external SVG references and prevents exact raster split leakage", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "svgx-dataset-invalid-"));
  try {
    const manifest = path.join(root, "source.json");
    await writeFile(path.join(root, item.svg), svg);
    await writeFile(
      path.join(root, "duplicate.svg"),
      svg.replace("<path", "<!-- duplicated geometry --><path"),
    );
    await writeFile(
      manifest,
      JSON.stringify({
        items: [item, { ...item, group: "unrelated", svg: "duplicate.svg" }],
      }),
    );
    const duplicate = path.join(root, "duplicate");
    await expect(build(manifest, duplicate)).rejects.toThrow(
      /Identical clean raster assigned/,
    );
    await expect(
      readFile(path.join(duplicate, "manifest.jsonl")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(
      path.join(root, item.svg),
      svg.replace("</svg>", '<use href="other.svg#path"/></svg>'),
    );
    await writeFile(manifest, JSON.stringify({ items: [item] }));
    await expect(build(manifest, path.join(root, "external"))).rejects.toThrow(
      /Unsupported SVG reference/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects manifest paths and symlinks that escape the source directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "svgx-dataset-path-"));
  try {
    const sourceDir = path.join(root, "source");
    await mkdir(sourceDir);
    await writeFile(path.join(root, "outside.svg"), svg);
    const manifest = path.join(sourceDir, "source.json");
    await writeFile(
      manifest,
      JSON.stringify({ items: [{ ...item, svg: "../outside.svg" }] }),
    );
    await expect(build(manifest, path.join(root, "traversal"))).rejects.toThrow(
      /inside the manifest directory/,
    );
    if (process.platform !== "win32") {
      await symlink(
        path.join(root, "outside.svg"),
        path.join(sourceDir, "link.svg"),
      );
      await writeFile(
        manifest,
        JSON.stringify({ items: [{ ...item, svg: "link.svg" }] }),
      );
      await expect(build(manifest, path.join(root, "symlink"))).rejects.toThrow(
        /inside the manifest directory/,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("audits a published dataset and flags near-duplicate targets across splits", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "svgx-dataset-audit-"));
  const audit = (output: string) =>
    run(process.execPath, ["scripts/audit-training-dataset.mjs", output]);
  try {
    const curated = path.join(root, "curated");
    const corpus = "examples/training-data/corpus";
    await build(path.join(corpus, "manifest.json"), curated);
    expect(JSON.parse((await audit(curated)).stdout)).toMatchObject({
      rows: 128,
      legacyRows: 0,
      uniqueTargets: 32,
      bySplit: { train: 23, validation: 4, test: 5 },
      flagged: 0,
    });
    const graph = path.join(root, "similarity.json");
    await run(process.execPath, [
      "scripts/audit-training-dataset.mjs",
      curated,
      "--similarity-graph",
      graph,
    ]);
    expect(JSON.parse(await readFile(graph, "utf8"))).toMatchObject({
      threshold: 0.82,
      edges: expect.any(Array),
    });
    const notice = "lucide-LICENSE.txt";
    expect(await readFile(path.join(curated, "notices", notice), "utf8")).toBe(
      await readFile(path.join(corpus, "lucide", notice), "utf8"),
    );
    const index = await readFile(path.join(curated, "manifest.jsonl"), "utf8");
    const first = JSON.parse(index.split("\n")[0]);
    for (const [relative, replacement, error] of [
      [
        first.input,
        await readFile(path.join(curated, first.target)),
        /Raster pixels do not match manifest/,
      ],
      [
        first.target,
        await readFile(path.join(curated, first.input)),
        /Raster pixels do not match manifest/,
      ],
      [first.reference, Buffer.from(svg), /Reference does not match manifest/],
    ] as const) {
      const file = path.join(curated, relative);
      const original = await readFile(file);
      await writeFile(file, replacement);
      await expect(audit(curated)).rejects.toThrow(error);
      await writeFile(file, original);
    }
    const version1 = index
      .trimEnd()
      .split("\n")
      .map((line) => {
        const record = JSON.parse(line);
        delete record.inputPixelSha256;
        return JSON.stringify({ ...record, schemaVersion: 1 });
      });
    await writeFile(
      path.join(curated, "manifest.jsonl"),
      version1.join("\n") + "\n",
    );
    expect(JSON.parse((await audit(curated)).stdout)).toMatchObject({
      rows: 128,
      legacyRows: 128,
      flagged: 0,
    });

    const manifest = path.join(root, "source.json");
    await Promise.all([
      writeFile(path.join(root, "train.svg"), svg),
      writeFile(
        path.join(root, "validation.svg"),
        svg.replace('stroke="black"', 'stroke="#333333"'),
      ),
      writeFile(
        path.join(root, "test.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="40"><rect x="8" y="8" width="32" height="24"/></svg>',
      ),
      writeFile(
        manifest,
        JSON.stringify({
          variants: 1,
          items: [
            { ...item, svg: "train.svg", group: "maki/airport" },
            { ...item, svg: "validation.svg", group: "lucide/bug" },
            { ...item, svg: "test.svg", group: "lucide/orbit" },
          ],
        }),
      ),
    ]);
    const near = path.join(root, "near");
    await build(manifest, near);
    await expect(audit(near)).rejects.toThrow(/Review cross-split silhouettes/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
