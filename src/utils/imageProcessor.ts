import slugify from "slugify";
import { canParallelize, quantizeColorInParallel } from "../core/colorParallel";
import { getVectorWorkerPool, type WorkResult } from "../core/workerPool";
import { MAX_PALETTE_COLORS } from "../core/vectorDocument";
import { validateImageDimensions } from "./imageDimensions";
import type {
  ConversionMode,
  ConversionProgress,
  ConversionResult,
  ExportFormat,
  WorkerConversionOptions,
} from "../core/vectorDocument";

export type TurnPolicy =
  "black" | "white" | "left" | "right" | "minority" | "majority";
export type FillStrategy = "dominant" | "mean" | "median" | "spread";

export interface TracingParams {
  mode: ConversionMode;
  turdSize: number;
  turnPolicy: TurnPolicy;
  alphaMax: number;
  optCurve: boolean;
  optTolerance: number;
  threshold: number;
  blackOnWhite: boolean;
  color: string;
  background: string;
  invert: boolean;
  highestQuality: boolean;
  colorSteps: number;
  colorCurveFit: boolean;
  fillStrategy: FillStrategy;
  strokeWidth: number;
  centerlineCurveFit: boolean;
  normalizeScanLighting: boolean;
  maxPaths: number;
  svgoOptimize: boolean;
}

export const DEFAULT_PARAMS: TracingParams = {
  mode: "bw",
  turdSize: 2,
  turnPolicy: "minority",
  alphaMax: 1,
  optCurve: true,
  optTolerance: 0.2,
  threshold: 128,
  blackOnWhite: true,
  color: "#000000",
  background: "transparent",
  invert: false,
  highestQuality: false,
  colorSteps: 8,
  colorCurveFit: false,
  fillStrategy: "dominant",
  strokeWidth: 2,
  centerlineCurveFit: false,
  normalizeScanLighting: false,
  maxPaths: 2000,
  svgoOptimize: true,
};

export const PROGRESS_STEPS: Record<string, string> = {
  idle: "",
  loading: "Loading image...",
  analyzing: "Decoding image...",
  tracing: "Tracing image contours...",
  colorProcessing: "Quantizing and tracing color regions...",
  optimizing: "Optimizing SVG output...",
  done: "Done!",
  error: "An error occurred",
};

type LogCallback = (
  step: string,
  message: string,
  isError: boolean,
  timestamp: string,
) => void;
type ProgressCallback = (status: string) => void;

export interface RawImageInput {
  pixels: ArrayBuffer;
  width: number;
  height: number;
}

export const compositeRgbaOverWhite = (
  source: ArrayBuffer | Uint8ClampedArray,
): Uint8ClampedArray => {
  const input =
    source instanceof Uint8ClampedArray
      ? source
      : new Uint8ClampedArray(source);
  // Own the transferable buffer, but only blend pixels that have alpha.
  const output = new Uint8ClampedArray(input);
  for (let index = 0; index < input.length; index += 4) {
    if (input[index + 3] === 255) continue;
    const alpha = input[index + 3] / 255;
    output[index] = Math.round(input[index] * alpha + 255 * (1 - alpha));
    output[index + 1] = Math.round(
      input[index + 1] * alpha + 255 * (1 - alpha),
    );
    output[index + 2] = Math.round(
      input[index + 2] * alpha + 255 * (1 - alpha),
    );
    output[index + 3] = 255;
  }
  return output;
};

export const formatTimestamp = (): string =>
  new Date().toISOString().split("T")[1].split(".")[0];

export const isNetworkClient = (): boolean => {
  if (typeof window === "undefined") return false;
  return !["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
};

const now = (): number =>
  typeof performance === "undefined" ? Date.now() : performance.now();
const log = (
  step: string,
  message: string,
  callback?: LogCallback,
  isError = false,
): void => {
  callback?.(step, message, isError, formatTimestamp());
};

const decodeImage = async (
  input: string | RawImageInput,
  maxDimension: number,
  signal?: AbortSignal,
): Promise<{ pixels: Uint8ClampedArray; width: number; height: number }> => {
  if (signal?.aborted)
    throw new DOMException("Conversion cancelled", "AbortError");
  if (typeof input !== "string") {
    const width = Math.floor(input.width);
    const height = Math.floor(input.height);
    if (
      width < 1 ||
      height < 1 ||
      width > 8192 ||
      height > 8192 ||
      input.pixels.byteLength !== width * height * 4
    ) {
      throw new Error("Desktop decoder returned invalid RGBA dimensions");
    }
    return {
      pixels: compositeRgbaOverWhite(input.pixels),
      width,
      height,
    };
  }
  const response = await fetch(input, { signal });
  if (!response.ok)
    throw new Error(`Unable to read image (${response.status})`);
  // Apply EXIF orientation explicitly so the browser path and the desktop
  // decoder agree on portrait images from cameras and phones.
  const blob = await response.blob();
  validateImageDimensions(new Uint8Array(await blob.arrayBuffer()));
  if (signal?.aborted)
    throw new DOMException("Conversion cancelled", "AbortError");
  const bitmap = await createImageBitmap(blob, {
    imageOrientation: "from-image",
  });
  try {
    const scale = Math.min(
      1,
      maxDimension / Math.max(bitmap.width, bitmap.height),
    );
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas =
      typeof OffscreenCanvas === "undefined"
        ? Object.assign(document.createElement("canvas"), { width, height })
        : new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context)
      throw new Error("This browser cannot create a 2D image surface");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    return {
      pixels: context.getImageData(0, 0, width, height).data,
      width,
      height,
    };
  } finally {
    bitmap.close();
  }
};

const toWorkerOptions = (params: TracingParams): WorkerConversionOptions => ({
  normalizeScanLighting: params.normalizeScanLighting,
  mode: params.mode,
  threshold: Math.max(0, Math.min(255, params.threshold)),
  turdSize: Math.max(0, params.turdSize),
  turnPolicy: params.turnPolicy,
  alphaMax: params.alphaMax,
  optCurve:
    params.mode === "color"
      ? params.colorCurveFit
      : params.mode === "centerline"
        ? params.centerlineCurveFit
        : params.optCurve,
  optTolerance: Math.max(0, params.optTolerance),
  blackOnWhite: params.blackOnWhite,
  invert: params.invert,
  foregroundColor: params.color,
  backgroundColor: params.background,
  colorSteps: Math.max(2, Math.min(MAX_PALETTE_COLORS, params.colorSteps)),
  fillStrategy: params.fillStrategy,
  strokeWidth: Math.max(0.1, params.strokeWidth),
  maxPaths: Math.max(1, params.maxPaths),
});

let sequence = 0;
const nextJobId = (): string => `conversion-${Date.now()}-${++sequence}`;

type InternalConversionResult = Omit<ConversionResult, "document" | "svg"> & {
  document?: ConversionResult["document"];
  content: string;
};

const executeConversion = async (
  imageData: string | RawImageInput,
  params: TracingParams,
  progressCallback: ProgressCallback,
  detailedLogCallback?: LogCallback,
  signal?: AbortSignal,
  priority: "interactive" | "batch" = "interactive",
  includeDocument = true,
  outputFormat: ExportFormat = "svg",
): Promise<InternalConversionResult> => {
  const totalStart = now();
  progressCallback("loading");
  log("START", "Decoding source image", detailedLogCallback);
  const decodeStart = now();
  const decoded = await decodeImage(
    imageData,
    params.highestQuality ? 2000 : 1000,
    signal,
  );
  const decodeMs = now() - decodeStart;
  log("METRIC", `decode=${Math.round(decodeMs)}ms`, detailedLogCallback);
  const options = toWorkerOptions(params);
  progressCallback(options.mode === "color" ? "colorProcessing" : "tracing");
  const onProgress = (progress: ConversionProgress): void => {
    if (progress.phase === "optimize") progressCallback("optimizing");
    log(
      "PROGRESS",
      `${progress.percent}% ${progress.message}`,
      detailedLogCallback,
    );
  };
  const runSequential = (): Promise<WorkResult> => {
    const pixelBuffer =
      decoded.pixels.byteOffset === 0 &&
      decoded.pixels.byteLength === decoded.pixels.buffer.byteLength
        ? (decoded.pixels.buffer as ArrayBuffer)
        : new Uint8ClampedArray(decoded.pixels).buffer;
    return getVectorWorkerPool().run(
      {
        kind: "convert",
        width: decoded.width,
        height: decoded.height,
        pixels: pixelBuffer,
        options,
        includeDocument,
        optimizeSvg: params.svgoOptimize,
        outputFormat,
      },
      { jobId: nextJobId(), priority, signal, onProgress },
    );
  };
  let result: WorkResult;
  let parallelQuantizeMs = 0;
  // The batch pool parallelizes across images. Keep quantization and
  // assembly in the same worker so each image needs only one dispatch.
  if (
    priority === "interactive" &&
    options.mode === "color" &&
    canParallelize(decoded.width * decoded.height)
  ) {
    try {
      const quantizeStart = now();
      const quantization = await quantizeColorInParallel(
        decoded.pixels,
        decoded.width,
        decoded.height,
        options,
        signal,
      );
      const quantizeWallMs = now() - quantizeStart;
      result = await getVectorWorkerPool().run(
        {
          kind: "assemble-color",
          width: decoded.width,
          height: decoded.height,
          labels: quantization.labels,
          palette: quantization.palette,
          options,
          includeDocument,
          optimizeSvg: params.svgoOptimize,
          outputFormat,
        },
        { jobId: nextJobId(), priority, signal, onProgress },
      );
      parallelQuantizeMs = quantizeWallMs;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError")
        throw error;
      log(
        "PROGRESS",
        "Parallel quantization unavailable; retrying single-threaded",
        detailedLogCallback,
      );
      result = await runSequential();
    }
  } else {
    result = await runSequential();
  }
  const { content, optimizeMs } = result;
  const totalMs = now() - totalStart;
  const quantizeMs = parallelQuantizeMs + result.quantizeMs;
  progressCallback("done");
  log("METRIC", `quantize=${Math.round(quantizeMs)}ms`, detailedLogCallback);
  log(
    "METRIC",
    `vectorize=${Math.round(result.vectorizeMs)}ms`,
    detailedLogCallback,
  );
  log(
    "METRIC",
    `serialize=${Math.round(result.serializeMs)}ms`,
    detailedLogCallback,
  );
  log("METRIC", `optimize=${Math.round(optimizeMs)}ms`, detailedLogCallback);
  log(
    "METRIC",
    `delivery=${Math.round(result.deliveryMs)}ms`,
    detailedLogCallback,
  );
  log("DONE", `Completed in ${Math.round(totalMs)}ms`, detailedLogCallback);
  return {
    document: result.document,
    content,
    metrics: {
      decodeMs,
      quantizeMs,
      vectorizeMs: result.vectorizeMs,
      serializeMs: result.serializeMs,
      optimizeMs,
      totalMs,
      inputPixels: decoded.width * decoded.height,
      outputPaths: result.outputPaths,
    },
    diagnostics: result.diagnostics,
  };
};

export const processImageDetailed = async (
  imageData: string | RawImageInput,
  params: TracingParams,
  progressCallback: ProgressCallback,
  detailedLogCallback?: LogCallback,
  signal?: AbortSignal,
  priority: "interactive" | "batch" = "interactive",
): Promise<ConversionResult> => {
  const result = await executeConversion(
    imageData,
    params,
    progressCallback,
    detailedLogCallback,
    signal,
    priority,
    true,
  );
  if (!result.document)
    throw new Error("Vector worker did not return authoritative geometry");
  const { content, document, metrics, diagnostics } = result;
  return { svg: content, document, metrics, diagnostics };
};

export const processImageBatch = async (
  imageData: RawImageInput,
  params: TracingParams,
  signal?: AbortSignal,
  outputFormat: ExportFormat = "svg",
): Promise<string> =>
  (
    await executeConversion(
      imageData,
      params,
      () => undefined,
      undefined,
      signal,
      "batch",
      false,
      outputFormat,
    )
  ).content;

export const processImage = async (
  imageData: string,
  params: TracingParams,
  progressCallback: ProgressCallback,
  detailedLogCallback?: LogCallback,
  signal?: AbortSignal,
): Promise<string> =>
  (
    await processImageDetailed(
      imageData,
      params,
      progressCallback,
      detailedLogCallback,
      signal,
    )
  ).svg;

export const getOptimizedFilename = (originalName: string): string => {
  const base = originalName.replace(/\.[^/.]+$/, "");
  return slugify(base, { lower: true, strict: true }) || "image";
};

export const simplifyForComplexImages = (
  params: TracingParams,
): TracingParams => ({
  ...params,
  turdSize: Math.max(params.turdSize, 8),
  optTolerance: Math.max(params.optTolerance, 1.2),
  highestQuality: false,
});

// Transport location must never change conversion output.
export const simplifyForNetworkClients = (
  params: TracingParams,
): TracingParams => ({ ...params });
