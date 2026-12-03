// Keep visually similar source families in a single split, using an audited graph.
import { readFile, writeFile } from "node:fs/promises";
const [manifestFile, graphFile, output, ...extra] = process.argv.slice(2);
if (!manifestFile || !graphFile || !output || extra.length)
  throw new Error(
    "Usage: node scripts/group-similar-sources.mjs MANIFEST GRAPH NEW_MANIFEST",
  );
const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
const graph = JSON.parse(await readFile(graphFile, "utf8"));
if (
  !Array.isArray(manifest.items) ||
  !Array.isArray(graph.edges) ||
  graph.threshold !== 0.82
)
  throw new Error("Invalid manifest or similarity graph");
const bySource = new Map(),
  parent = new Map();
for (const item of manifest.items) {
  if (
    typeof item.svg !== "string" ||
    typeof item.group !== "string" ||
    bySource.has(item.svg)
  )
    throw new Error("Invalid or duplicate source");
  bySource.set(item.svg, item.group);
  if (!parent.has(item.group)) parent.set(item.group, item.group);
}
function find(group) {
  let root = group;
  while (parent.get(root) !== root) root = parent.get(root);
  while (parent.get(group) !== group) {
    const next = parent.get(group);
    parent.set(group, root);
    group = next;
  }
  return root;
}
for (const edge of graph.edges) {
  if (
    !Array.isArray(edge) ||
    edge.length !== 3 ||
    !bySource.has(edge[0]) ||
    !bySource.has(edge[1]) ||
    typeof edge[2] !== "number" ||
    edge[2] < graph.threshold ||
    edge[2] > 1
  )
    throw new Error("Invalid similarity edge");
  const a = find(bySource.get(edge[0])),
    b = find(bySource.get(edge[1]));
  if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
}
const counts = new Map();
for (const item of manifest.items) {
  item.sourceGroup = item.group;
  item.group = find(item.group);
  counts.set(item.group, (counts.get(item.group) || 0) + 1);
}
manifest.grouping = {
  method: "connected-components-of-32px-silhouette-iou",
  threshold: graph.threshold,
  edgeCount: graph.edges.length,
  groupCount: counts.size,
  largestGroup: Math.max(...counts.values()),
};
await writeFile(output, JSON.stringify(manifest, null, 2) + "\n", {
  flag: "wx",
});
console.log(JSON.stringify(manifest.grouping));
