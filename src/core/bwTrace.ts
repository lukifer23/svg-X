import {
  getPaths,
  Bitmap,
  traceBitmap,
  type PathSegment,
} from "@cadit-app/potrace-ts";
import type {
  VectorDocument,
  VectorSubpath,
  WorkerConversionOptions,
} from "./vectorDocument";

const toSubpath = (
  segments: PathSegment[],
  width: number,
  mirrored: boolean,
): VectorSubpath | null => {
  if (segments.length === 0) return null;
  const mapX = (x: number): number => (mirrored ? width - x : x);
  const commands: VectorSubpath["commands"] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment.type === "POINT") {
      commands.push({
        type: index === 0 ? "M" : "L",
        x: mapX(segment.x),
        y: segment.y,
      });
    } else {
      commands.push({
        type: "C",
        x1: mapX(segment.x1),
        y1: segment.y1,
        x2: mapX(segment.x2),
        y2: segment.y2,
        x: mapX(segment.x),
        y: segment.y,
      });
    }
  }
  commands.push({ type: "Z" });
  return { commands, closed: true };
};

export const makeBlackAndWhiteDocument = (
  traced: ReturnType<typeof traceBitmap>,
  width: number,
  height: number,
  options: WorkerConversionOptions,
  mirrored: boolean,
): VectorDocument => {
  const subpaths = getPaths(traced)
    .map((path) => toSubpath(path, width, mirrored))
    .filter((path): path is VectorSubpath => path !== null);

  const background =
    options.backgroundColor === "transparent"
      ? []
      : [
          {
            id: "bw-background",
            fill: options.backgroundColor,
            stroke: "none",
            strokeWidth: 0,
            opacity: 1,
            fillRule: "nonzero" as const,
            subpaths: [
              {
                closed: true,
                commands: [
                  { type: "M" as const, x: 0, y: 0 },
                  { type: "L" as const, x: width, y: 0 },
                  { type: "L" as const, x: width, y: height },
                  { type: "L" as const, x: 0, y: height },
                  { type: "Z" as const },
                ],
              },
            ],
          },
        ];

  return {
    version: 1,
    width,
    height,
    mode: "bw",
    shapes: [
      ...background,
      ...(subpaths.length === 0
        ? []
        : [
            {
              id: "bw-foreground",
              fill: options.foregroundColor,
              stroke: "none",
              strokeWidth: 0,
              opacity: 1,
              fillRule: "evenodd" as const,
              subpaths,
            },
          ]),
    ],
  };
};

export const potraceOptions = (options: WorkerConversionOptions) => ({
  turnpolicy: options.turnPolicy === "left" ? "right" : options.turnPolicy,
  turdsize: options.turdSize,
  optcurve: options.optCurve,
  alphamax: options.alphaMax,
  opttolerance: options.optTolerance,
});

export const traceBlackAndWhite = (
  source: Uint8ClampedArray,
  width: number,
  height: number,
  options: WorkerConversionOptions,
): VectorDocument => {
  const bitmap = new Bitmap(width, height);
  const mirrored = options.turnPolicy === "left";
  const invert = options.invert || !options.blackOnWhite;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const offset = (row + (mirrored ? width - 1 - x : x)) * 4;
      let red = source[offset];
      let green = source[offset + 1];
      let blue = source[offset + 2];
      if (source[offset + 3] !== 255) {
        const alpha = source[offset + 3] / 255;
        const white = 255 * (1 - alpha);
        red = Math.round(red * alpha + white);
        green = Math.round(green * alpha + white);
        blue = Math.round(blue * alpha + white);
      }
      if (invert) {
        red = 255 - red;
        green = 255 - green;
        blue = 255 - blue;
      }
      const luminance = Math.round(
        0.2126 * red + 0.7153 * green + 0.0721 * blue,
      );
      bitmap.data[row + x] = luminance > options.threshold ? 0 : 1;
    }
  }
  return tracePreparedBitmap(bitmap, options);
};

const tracePreparedBitmap = (
  bitmap: Bitmap,
  options: WorkerConversionOptions,
): VectorDocument =>
  makeBlackAndWhiteDocument(
    traceBitmap(bitmap, potraceOptions(options)),
    bitmap.width,
    bitmap.height,
    options,
    options.turnPolicy === "left",
  );

/** Trace a thresholded mask whose pixels have already been mirrored for left turns. */
export const traceBlackAndWhiteMask = (
  mask: Uint8Array,
  width: number,
  height: number,
  options: WorkerConversionOptions,
): VectorDocument => {
  if (mask.length !== width * height) throw new Error("Invalid B&W mask size");
  const bitmap = new Bitmap(width, height);
  bitmap.data.set(mask);
  return tracePreparedBitmap(bitmap, options);
};
