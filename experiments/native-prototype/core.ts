import { traceBlackAndWhite, traceBlackAndWhiteMask, makeBlackAndWhiteDocument, potraceOptions } from "../../src/core/bwTrace";
import { Path, Point } from "@cadit-app/potrace-ts";
import processPath from "../../node_modules/@cadit-app/potrace-ts/dist/processPath.js";
import { compositeOverWhite } from "../../src/core/composite";
import { traceCenterlines } from "../../src/core/centerline";
import { traceColorDocument, colorSeeds, quantizeColor, assembleColorDocument, type ComponentMerger } from "../../src/core/colorTrace";
import { serializeExport } from "../../src/core/vectorExport";
import type { ExportFormat, VectorDocument, WorkerConversionOptions } from "../../src/core/vectorDocument";
type NativeOptions = WorkerConversionOptions & { optimizeSvg?: boolean };
declare const svgxNative: { merge(data: ArrayBuffer, width: number, height: number, differences: number[], paletteSize: number, budget: number, minimumArea: number): ArrayBuffer } | undefined;

const nativeMerge: ComponentMerger = (labels, width, height, palette, budget, minimumArea = 1) => {
  if (typeof svgxNative === "undefined") throw new Error("Native component bridge is unavailable");
  const buffer = (labels.byteOffset === 0 && labels.byteLength === labels.buffer.byteLength
    ? labels.buffer
    : labels.slice().buffer) as ArrayBuffer;
  const differences: number[] = [];
  for (const source of palette) for (const target of palette)
    differences.push((source.l - target.l) ** 2 + (source.a - target.a) ** 2 + (source.b - target.b) ** 2);
  const packed = svgxNative.merge(buffer, width, height, differences, palette.length, budget, minimumArea);
  if (packed.byteLength === 0) throw new Error("Image exceeds the safe color complexity limit or conversion was cancelled");
  if (packed.byteLength !== labels.length + 12) throw new Error("Invalid native component data");
  const header = new DataView(packed);
  const initial = header.getInt32(0, true), remaining = header.getInt32(4, true), merged = header.getInt32(8, true);
  if (initial < 0 || remaining < 0 || merged !== initial - remaining) throw new Error("Invalid native component counts");
  return { labels: new Uint8Array(packed, 12), initial, remaining, merged };
};

function trace(buffer: ArrayBuffer, width: number, height: number, options: WorkerConversionOptions) {
  if (width < 1 || height < 1 || buffer.byteLength !== width * height * 4) throw new Error("Invalid image pixels");
  const pixels = new Uint8ClampedArray(buffer);
  compositeOverWhite(pixels);
  if (options.mode === "color" && typeof svgxNative !== "undefined") {
    const quantization = quantizeColor(pixels, colorSeeds(pixels, options));
    return assembleColorDocument(quantization.labels, quantization.palette, width, height, options, undefined, nativeMerge);
  }
  return options.mode === "bw" ? traceBlackAndWhite(pixels, width, height, options)
    : options.mode === "centerline" ? traceCenterlines(pixels, width, height, options)
    : options.mode === "color" ? traceColorDocument(pixels, width, height, options)
    : (() => { throw new Error("Invalid conversion mode"); })();
}

type Input = "rgba" | "mask" | "contours";

export function convert(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  options: NativeOptions,
  format?: ExportFormat,
  input: Input = "rgba",
) {
  const started = Date.now();
  const document = input === "contours"
    ? traceContours(buffer, width, height, options)
    : input === "mask"
      ? traceBlackAndWhiteMask(new Uint8Array(buffer), width, height, options)
      : trace(buffer, width, height, options);
  const traced = Date.now();
  const compact = document.mode === "color" && options.optimizeSvg !== false;
  if (format) return serializeExport(document, format, compact);

  const svg = serializeExport(document, "svg", compact);
  const serialized = Date.now();
  const documentJson = JSON.stringify(document);
  return {
    svg,
    documentJson,
    timings: { trace: traced - started, svg: serialized - traced, cache: Date.now() - serialized },
  };
}

export function serializeCached(documentJson: string, format: Exclude<ExportFormat, "svg">) {
  return serializeExport(JSON.parse(documentJson) as VectorDocument, format);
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
  processPath(paths, potraceOptions(options));
  return makeBlackAndWhiteDocument(paths, width, height, options, options.turnPolicy === "left");
}
