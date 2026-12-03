import { optimize } from "svgo/browser";
export const run = (svg: string) => optimize(svg, { plugins: [{ name: "preset-default", params: { overrides: { cleanupIds: false } } }] }).data;
