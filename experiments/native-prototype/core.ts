import { traceBlackAndWhite, traceBlackAndWhiteMask, makeBlackAndWhiteDocument } from "../../src/core/bwTrace";
import { Path, Point } from "@cadit-app/potrace-ts";
import processPath from "../../node_modules/@cadit-app/potrace-ts/dist/processPath.js";
import { traceCenterlines } from "../../src/core/centerline";
import { traceColorDocument, colorSeeds, quantizeColor, assembleColorDocument, type ComponentMerger } from "../../src/core/colorTrace";
import { serializeVectorDocument } from "../../src/core/serialize";
import { serializeDxf, serializeEps, serializePathJson } from "../../src/core/vectorExport";
import type { VectorDocument, WorkerConversionOptions } from "../../src/core/vectorDocument";
type NativeOptions = WorkerConversionOptions & { optimizeSvg?: boolean };
declare const svgxNative: { merge(data: ArrayBuffer, width: number, height: number, differences: number[], paletteSize: number, budget: number, minimumArea: number): ArrayBuffer } | undefined;

const nativeMerge: ComponentMerger = (labels, width, height, palette, budget, minimumArea = 1) => {
  if (typeof svgxNative === "undefined") throw new Error("Native component bridge is unavailable");
  const buffer = labels.buffer.slice(labels.byteOffset, labels.byteOffset + labels.byteLength) as ArrayBuffer;
  const differences: number[] = [];
  for (const source of palette) for (const target of palette)
    differences.push((source.l - target.l) ** 2 + (source.a - target.a) ** 2 + (source.b - target.b) ** 2);
  const packed = svgxNative.merge(buffer, width, height, differences, palette.length, budget, minimumArea);
  if (packed.byteLength === 0) throw new Error("Image exceeds the safe color complexity limit or conversion was cancelled");
  if (packed.byteLength !== labels.length + 12) throw new Error("Invalid native component data");
  const header = new DataView(packed);
  const initial = header.getInt32(0, true), remaining = header.getInt32(4, true), merged = header.getInt32(8, true);
  if (initial < 0 || remaining < 0 || merged !== initial - remaining) throw new Error("Invalid native component counts");
  return { labels: new Uint8Array(packed.slice(12)), initial, remaining, merged };
};

function trace(buffer: ArrayBuffer, width: number, height: number, options: WorkerConversionOptions) {
  if (width < 1 || height < 1 || buffer.byteLength !== width * height * 4) throw new Error("Invalid image pixels");
  const pixels = new Uint8ClampedArray(buffer);
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (alpha !== 255) {
      for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(pixels[i + c] * alpha / 255 + 255 - alpha);
      pixels[i + 3] = 255;
    }
  }
  if (options.mode === "color" && typeof svgxNative !== "undefined") {
    const quantization = quantizeColor(pixels, colorSeeds(pixels, options));
    return assembleColorDocument(quantization.labels, quantization.palette, width, height, options, undefined, nativeMerge);
  }
  return options.mode === "bw" ? traceBlackAndWhite(pixels, width, height, options)
    : options.mode === "centerline" ? traceCenterlines(pixels, width, height, options)
    : options.mode === "color" ? traceColorDocument(pixels, width, height, options)
    : (() => { throw new Error("Invalid conversion mode"); })();
}

function serializeAll(doc: VectorDocument, options: NativeOptions, tracedAt: number, start: number) {
  const traced = tracedAt;
  const svg = serializeVectorDocument(doc, { compact: options.mode === "color" && options.optimizeSvg !== false });
  const svgDone = Date.now();
  const eps = serializeEps(doc);
  const epsDone = Date.now();
  const dxf = serializeDxf(doc);
  const dxfDone = Date.now();
  const json = serializePathJson(doc);
  const jsonDone = Date.now();
  return {
    svg, eps, dxf, json,
    timings: { trace: traced - start, svg: svgDone - traced, eps: epsDone - svgDone, dxf: dxfDone - epsDone, json: jsonDone - dxfDone },
  };
}

export function convertAll(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions) {
  const start = Date.now();
  const doc = trace(buffer, width, height, options);
  return serializeAll(doc, options, Date.now(), start);
}

function serializePreview(doc: VectorDocument, options: NativeOptions, tracedAt: number, start: number) {
  const svg = serializeVectorDocument(doc, { compact: options.mode === "color" && options.optimizeSvg !== false });
  const svgDone = Date.now();
  const documentJson = JSON.stringify(doc);
  return { svg, documentJson, timings: { trace: tracedAt - start, svg: svgDone - tracedAt, cache: Date.now() - svgDone } };
}

export function convertPreview(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions) {
  const start = Date.now();
  const doc = trace(buffer, width, height, options);
  return serializePreview(doc, options, Date.now(), start);
}

export function convertContoursPreview(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions) {
  const start = Date.now();
  const doc = traceContours(buffer, width, height, options);
  return serializePreview(doc, options, Date.now(), start);
}

export function serializeCached(documentJson: string, format: string): string {
  const doc = JSON.parse(documentJson) as VectorDocument;
  switch (format) {
    case "eps": return serializeEps(doc);
    case "dxf": return serializeDxf(doc);
    case "json": return serializePathJson(doc);
    default: throw new Error("Unsupported cached export format");
  }
}

function serializeOne(doc: VectorDocument, options: NativeOptions, format: string): string {
  switch (format) {
    case "svg": return serializeVectorDocument(doc, { compact: options.mode === "color" && options.optimizeSvg !== false });
    case "eps": return serializeEps(doc);
    case "dxf": return serializeDxf(doc);
    case "json": return serializePathJson(doc);
    default: throw new Error("Invalid export format");
  }
}

export function convert(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions, format: string): string {
  return serializeOne(trace(buffer, width, height, options), options, format);
}

export function convertMaskAll(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions) {
  const start = Date.now();
  const doc = traceBlackAndWhiteMask(new Uint8Array(buffer), width, height, options);
  return serializeAll(doc, options, Date.now(), start);
}

export function convertMaskPreview(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions) {
  const start = Date.now();
  const doc = traceBlackAndWhiteMask(new Uint8Array(buffer), width, height, options);
  return serializePreview(doc, options, Date.now(), start);
}

export function convertMask(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions, format: string): string {
  return serializeOne(traceBlackAndWhiteMask(new Uint8Array(buffer), width, height, options), options, format);
}

function traceContours(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions): VectorDocument {
  const values = new Int32Array(buffer);
  if (values.length === 0) throw new Error("Invalid contour data");
  const paths: Path[] = [];
  let offset = 1;
  for (let i = 0; i < values[0]; i++) {
    if (offset + 3 > values.length) throw new Error("Invalid contour header");
    const count = values[offset++], area = values[offset++], isHole = values[offset++] !== 0;
    if (count < 1 || offset + count * 2 > values.length) throw new Error("Invalid contour points");
    const points: Point[] = [];
    for (let j = 0; j < count; j++) points.push(new Point(values[offset++], values[offset++]));
    paths.push(new Path(points, area, isHole));
  }
  if (offset !== values.length) throw new Error("Unexpected contour data");
  processPath(paths, { turnpolicy: options.turnPolicy === "left" ? "right" : options.turnPolicy,
    turdsize: options.turdSize, alphamax: options.alphaMax, optcurve: options.optCurve, opttolerance: options.optTolerance });
  return makeBlackAndWhiteDocument(paths, width, height, options, options.turnPolicy === "left");
}

export function convertContoursAll(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions) {
  const start = Date.now();
  const doc = traceContours(buffer, width, height, options);
  return serializeAll(doc, options, Date.now(), start);
}

export function convertContours(buffer: ArrayBuffer, width: number, height: number, options: NativeOptions, format: string): string {
  return serializeOne(traceContours(buffer, width, height, options), options, format);
}
