import { describe, expect, test } from "vitest";
import { traceBlackAndWhite, traceBlackAndWhiteMask } from "./bwTrace";
import { mergeComponentsToBudget as mergeReference } from "./colorComponents";
import {
  accumulatePaletteSums,
  assembleColorDocument,
  deduplicateShapes,
  findLabelComponents,
  labelPixels,
  mergeComponentsToBudget,
  paletteSeeds,
  precomputePixelLabs,
  rgbToOklab,
  traceColorDocument,
  wuVarianceSeeds,
} from "./colorTrace";
import { thinBinaryMask, walkSkeleton } from "./centerline";
import { serializeVectorDocument } from "./serialize";
import type { VectorShape, WorkerConversionOptions } from "./vectorDocument";

const options = (
  overrides: Partial<WorkerConversionOptions> = {},
): WorkerConversionOptions => ({
  mode: "bw",
  threshold: 128,
  turdSize: 0,
  turnPolicy: "minority",
  alphaMax: 1,
  optCurve: true,
  optTolerance: 0.2,
  blackOnWhite: true,
  invert: false,
  foregroundColor: "#000000",
  backgroundColor: "transparent",
  colorSteps: 3,
  fillStrategy: "dominant",
  strokeWidth: 1,
  maxPaths: 100,
  ...overrides,
});

const rgba = (
  width: number,
  height: number,
  pixel: (x: number, y: number) => readonly [number, number, number, number],
): Uint8ClampedArray => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1)
      data.set(pixel(x, y), (y * width + x) * 4);
  }
  return data;
};

describe("color region topology", () => {
  test("collapses adjacent labels with identical exported paint before budgeting", () => {
    const swatch = (r: number, count: number) => ({
      ...rgbToOklab(r, 45, 70),
      r,
      g: 45,
      blue: 70,
      count,
    });
    const palette = [swatch(119.9, 2), swatch(120.1, 2), swatch(121, 2)];
    const labels = Uint8Array.of(0, 1, 2, 0, 1, 2);
    const document = assembleColorDocument(
      labels,
      palette,
      3,
      2,
      options({ mode: "color", maxPaths: 2, optCurve: false }),
    );
    expect(document.shapes.map((shape) => shape.fill)).toEqual([
      "rgb(120,45,70)",
      "rgb(121,45,70)",
    ]);
    expect(document.diagnostics).toMatchObject({
      initialColorComponents: 2,
      outputPaths: 2,
      pathBudgetExceeded: false,
    });
    expect(labels).toEqual(Uint8Array.of(0, 1, 2, 0, 1, 2));
    expect(palette.map((entry) => entry.count)).toEqual([2, 2, 2]);
  });

  test("optimized color SVG replaces a disc and its matching background hole with one circle", () => {
    const pixels = rgba(128, 128, (x, y) =>
      (x + 0.5 - 64) ** 2 + (y + 0.5 - 64) ** 2 <= 40 ** 2
        ? [220, 25, 40, 255]
        : [255, 255, 255, 255],
    );
    const doc = traceColorDocument(
      pixels,
      128,
      128,
      options({ mode: "color", optCurve: false }),
    );
    const plain = serializeVectorDocument(doc);
    const optimized = serializeVectorDocument(doc, { compact: true });
    const disc = optimized.match(
      /<circle cx="64" cy="64" r="([\d.]+)" fill="#dc1928"\/>/,
    );
    expect(disc).not.toBeNull();
    expect(Number(disc?.[1])).toBeCloseTo(40, 1);
    expect(optimized.match(/<path /g)).toHaveLength(1);
    expect(optimized).toContain('d="M0 0H128V128H0V0Z"');
    expect(optimized.length).toBeLessThan(plain.length / 4);
    expect(serializeVectorDocument(doc)).toBe(plain);
  });

  test.each(["ring", "ellipse", "touching-color", "clipped"])(
    "optimized color SVG retains traced geometry for a %s",
    (kind) => {
      const pixels = rgba(96, 96, (x, y) => {
        const dx = x + 0.5 - (kind === "clipped" ? 14 : 48);
        const dy = y + 0.5 - 48;
        if (kind === "touching-color" && x >= 69 && x <= 74 && Math.abs(dy) < 7)
          return [0, 100, 210, 255];
        const distance =
          (dx / 24) ** 2 + (dy / (kind === "ellipse" ? 20 : 24)) ** 2;
        return distance <= 1 && (kind !== "ring" || distance >= 0.3)
          ? [220, 25, 40, 255]
          : [255, 255, 255, 255];
      });
      const doc = traceColorDocument(
        pixels,
        96,
        96,
        options({ mode: "color", optCurve: false }),
      );
      expect(serializeVectorDocument(doc, { compact: true })).not.toContain(
        "<circle ",
      );
    },
  );

  test("Wu seeds select the split that leaves the least within-group variance", () => {
    const grays = [16, 24, 200, 208];
    const pixels = rgba(grays.length, 1, (x) => {
      const value = grays[x];
      return [value, value, value, 255];
    });
    expect(
      wuVarianceSeeds(pixels, 2).map(({ r, count }) => [r, count]),
    ).toEqual([
      [20, 2],
      [204, 2],
    ]);
  });

  test("an unsplittable high-variance Wu bin cannot block other splits", () => {
    const pixels = rgba(4098, 1, (x) => {
      const value = x < 2 ? 16 + x * 8 : x % 2 ? 247 : 240;
      return [value, value, value, 255];
    });
    expect(wuVarianceSeeds(pixels, 3).map(({ r }) => r)).toEqual([
      16, 24, 243.5,
    ]);
  });

  test("keeps exact palette assignments across RGB cache collisions and palette changes", () => {
    // Grays 255 and 39 share a cache slot for this input size.
    const shades = [0, 255, 39, ...Array.from({ length: 23 }, (_, i) => i + 1)];
    const pixels = rgba(shades.length * 2, 1, (x) => {
      const shade = shades[x % shades.length];
      return [shade, shade, shade, x === 0 ? 7 : 8];
    });
    const labs = precomputePixelLabs(pixels);
    const palette = [0, 255].map((value) => ({
      ...rgbToOklab(value, value, value),
      r: value,
      g: value,
      blue: value,
      count: 1,
    }));
    const first = [255, 1, ...Array<number>(24).fill(0)];
    const second = [0, 1, ...Array<number>(24).fill(0)];
    expect([...labelPixels(pixels, labs, palette)]).toEqual([
      ...first,
      ...second,
    ]);
    const reversed = [...palette].reverse();
    expect([...labelPixels(pixels, labs, reversed)]).toEqual(
      [...first, ...second].map((label) => (label === 255 ? 255 : 1 - label)),
    );
    // The same distance for both candidates must pick the first index.
    const tied = [palette[0], palette[0]];
    const sums = new Float64Array(8);
    accumulatePaletteSums(pixels, labs, tied, sums);
    expect([...sums]).toEqual([
      1140,
      1140,
      1140,
      pixels.length / 4 - 1,
      0,
      0,
      0,
      0,
    ]);
  });

  test.each([
    ["repeated colors and cache collisions", true],
    ["low color reuse", false],
  ])("matches scalar OKLab with %s", (_description, repeated) => {
    const pixels = new Uint8ClampedArray(32768 * 4 + 1).subarray(1);
    for (let pixel = 0; pixel < pixels.length / 4; pixel += 1) {
      const color = repeated && pixel % 2 === 0 ? 0 : pixel;
      pixels.set(
        [color & 255, color >> 8, (color * 13) & 255, pixel % 256],
        pixel * 4,
      );
    }
    const labs = precomputePixelLabs(pixels);
    expect(Boolean(labs.occurrences)).toBe(repeated);
    for (let pixel = 0; pixel < pixels.length / 4; pixel += 1) {
      const offset = pixel * 4;
      const expected = rgbToOklab(
        pixels[offset],
        pixels[offset + 1],
        pixels[offset + 2],
      );
      if (
        !Object.is(labs.l[pixel], Math.fround(expected.l)) ||
        !Object.is(labs.a[pixel], Math.fround(expected.a)) ||
        !Object.is(labs.b[pixel], Math.fround(expected.b))
      )
        throw new Error(`OKLab mismatch at pixel ${pixel}`);
    }
  });

  test("retains sixteen distinct flat regions when a larger palette is selected", () => {
    const pixels = rgba(32, 8, (x) => {
      const index = x >> 1;
      return [32 + (index % 4) * 64, 32 + (index >> 2) * 64, 96, 255];
    });
    const document = traceColorDocument(
      pixels,
      32,
      8,
      options({ mode: "color", colorSteps: 16, optCurve: false }),
    );
    expect(new Set(document.shapes.map((shape) => shape.fill)).size).toBe(16);
  });
  test("merges adjacent color islands to a path budget without dropping pixels", () => {
    const labels = Uint8Array.from([0, 1, 0, 1, 0, 1]);
    const result = mergeComponentsToBudget(
      labels,
      6,
      1,
      [
        { l: 0.5, a: 0, b: 0 },
        { l: 0.51, a: 0, b: 0 },
      ],
      2,
    );
    expect(result).toMatchObject({ initial: 6, remaining: 2, merged: 4 });
    expect([...result.labels].every((label) => label !== 255)).toBe(true);
  });

  test("keeps diagonal runs separate and breaks equal merge ties in raster order", () => {
    const diagonal = findLabelComponents(
      Uint8Array.of(1, 1, 255, 1, 255, 1, 255, 1, 1),
      3,
      3,
    );
    expect([...diagonal.componentAt]).toEqual([0, 0, -1, 0, -1, 1, -1, 1, 1]);
    expect(diagonal.components.map(({ area }) => area)).toEqual([3, 3]);

    const result = mergeComponentsToBudget(
      Uint8Array.of(0, 1, 2, 255),
      2,
      2,
      [
        { l: 0.5, a: 0, b: 0 },
        { l: 0, a: 0, b: 0 },
        { l: 1, a: 0, b: 0 },
      ],
      2,
    );
    expect([...result.labels]).toEqual([1, 1, 2, 255]);
  });

  test("matches the reference kernel across fragmented maps and merge budgets", () => {
    const palette = [0, 1, 2, 3].map((index) => ({ l: index / 4, a: 0, b: 0 }));
    let seed = 3877984;
    const next = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 16) % limit;
    };
    for (let trial = 0; trial < 128; trial += 1) {
      const width = 1 + next(30);
      const height = 1 + next(24);
      const labels = Uint8Array.from({ length: width * height }, () => {
        const label = next(5);
        return label === 4 ? 255 : label;
      });
      const budget = 1 + next(80);
      const minimumArea = 1 + next(14);
      expect(
        mergeComponentsToBudget(
          labels,
          width,
          height,
          palette,
          budget,
          minimumArea,
        ),
      ).toEqual(
        mergeReference(labels, width, height, palette, budget, minimumArea),
      );
    }
  });

  test("keeps boundary order when a large region gains indexed neighbors", () => {
    const width = 51;
    const height = 7;
    const labels = new Uint8Array(width * height);
    for (let x = 1; x < width - 1; x += 2) labels[width * 3 + x] = 1;
    const { components } = findLabelComponents(labels, width, height);
    expect(components[0].area).toBe(width * height - 25);
    expect([...components[0].neighbors]).toEqual(
      Array.from({ length: 25 }, (_, index) => [index + 1, 4]),
    );
    const merged = mergeComponentsToBudget(
      labels,
      width,
      height,
      [
        { l: 0, a: 0, b: 0 },
        { l: 1, a: 0, b: 0 },
      ],
      1,
    );
    expect(merged).toMatchObject({ initial: 26, remaining: 1, merged: 25 });
    expect(merged.labels).toEqual(new Uint8Array(width * height));
  });

  test("reports a soft path-budget warning instead of deleting disconnected art", () => {
    const pixels = rgba(5, 1, (x) =>
      x % 2 === 0 ? [220, 30, 30, 255] : [0, 0, 0, 0],
    );
    const document = traceColorDocument(
      pixels,
      5,
      1,
      options({ mode: "color", colorSteps: 2, maxPaths: 1, optCurve: false }),
    );
    expect(document.diagnostics).toMatchObject({
      requestedMaxPaths: 1,
      outputPaths: 3,
      pathBudgetExceeded: true,
    });
    expect(document.diagnostics?.warnings).toHaveLength(1);
  });

  test("assigns every pixel to one disjoint painted region and preserves a hole", () => {
    const width = 9;
    const height = 9;
    const pixels = rgba(width, height, (x, y) => {
      const inRing =
        x >= 2 &&
        x <= 6 &&
        y >= 2 &&
        y <= 6 &&
        !(x >= 3 && x <= 5 && y >= 3 && y <= 5);
      return inRing ? [20, 80, 220, 255] : [240, 40, 40, 255];
    });
    expect(wuVarianceSeeds(pixels, 2)).toHaveLength(2);
    const document = traceColorDocument(
      pixels,
      width,
      height,
      options({ mode: "color", colorSteps: 2 }),
    );
    expect(document.shapes).toHaveLength(2);
    expect(document.shapes.every((shape) => shape.fillRule === "evenodd")).toBe(
      true,
    );
    expect(document.shapes.some((shape) => shape.subpaths.length >= 2)).toBe(
      true,
    );
    expect(
      document.shapes.some((shape) =>
        shape.subpaths.some((path) =>
          path.commands.some((command) => command.type === "C"),
        ),
      ),
    ).toBe(true);
  });

  test("deduplicates exact same-paint geometry but never geometry with different paint", () => {
    const shape: VectorShape = {
      id: "a",
      fill: "#f00",
      stroke: "none",
      strokeWidth: 0,
      opacity: 1,
      fillRule: "evenodd",
      subpaths: [
        {
          closed: true,
          commands: [
            { type: "M", x: 0, y: 0 },
            { type: "L", x: 1, y: 0 },
            { type: "L", x: 1, y: 1 },
            { type: "Z" },
          ],
        },
      ],
    };
    const result = deduplicateShapes([
      shape,
      { ...shape, id: "duplicate" },
      { ...shape, id: "different-paint", fill: "#00f" },
    ]);
    expect(result.map(({ id }) => id)).toEqual(["a", "different-paint"]);
  });

  test("honors each documented palette seed strategy", () => {
    const pixels = rgba(12, 1, (x) =>
      x < 8
        ? [8, 10, 12, 255]
        : x < 10
          ? [120, 60, 40, 255]
          : [245, 240, 30, 255],
    );
    for (const strategy of ["dominant", "mean", "median", "spread"] as const) {
      const seeds = paletteSeeds(pixels, 3, strategy);
      expect(seeds.length).toBeGreaterThanOrEqual(2);
      expect(seeds.length).toBeLessThanOrEqual(3);
    }
  });

  test("does not paint fully transparent pixels as color regions", () => {
    const document = traceColorDocument(
      rgba(2, 1, (x) => (x === 0 ? [230, 40, 50, 255] : [20, 90, 220, 0])),
      2,
      1,
      options({ mode: "color", colorSteps: 2, optCurve: false }),
    );
    expect(document.shapes).toHaveLength(1);
    const xCoordinates = document.shapes[0].subpaths[0].commands.flatMap(
      (command) =>
        command.type === "M" || command.type === "L" ? [command.x] : [],
    );
    expect(xCoordinates.every((x) => x <= 1)).toBe(true);
  });
});

test("thins a cropped line the same way as the identical line with whitespace", () => {
  const width = 16;
  const height = 5;
  const cropped = new Uint8Array(width * height).fill(1);
  const paddedWidth = width + 4;
  const padded = new Uint8Array(paddedWidth * (height + 4));
  for (let y = 0; y < height; y += 1)
    padded.fill(
      1,
      (y + 2) * paddedWidth + 2,
      (y + 2) * paddedWidth + 2 + width,
    );
  const expected = thinBinaryMask(padded, paddedWidth, height + 4);
  const actual = thinBinaryMask(cropped, width, height);
  for (let y = 0; y < height; y += 1) {
    expect(actual.subarray(y * width, (y + 1) * width)).toEqual(
      expected.subarray(
        (y + 2) * paddedWidth + 2,
        (y + 2) * paddedWidth + 2 + width,
      ),
    );
  }
  expect(walkSkeleton(actual, width, height, 0.15).stats).toEqual({
    endpoints: 2,
    junctions: 0,
    cycles: 0,
  });
});

describe("centerline graph walking", () => {
  test("emits open chains and reports exact T-junction topology", () => {
    const width = 7;
    const height = 7;
    const mask = new Uint8Array(width * height);
    for (let x = 1; x <= 5; x += 1) mask[2 * width + x] = 1;
    for (let y = 2; y <= 5; y += 1) mask[y * width + 3] = 1;
    const result = walkSkeleton(mask, width, height, 0);
    expect(result.stats).toEqual({ endpoints: 3, junctions: 1, cycles: 0 });
    expect(result.subpaths).toHaveLength(3);
    expect(result.subpaths.every((path) => !path.closed)).toBe(true);
  });

  test("preserves a closed loop as one closed path", () => {
    const width = 6;
    const height = 6;
    const mask = new Uint8Array(width * height);
    for (let x = 1; x <= 4; x += 1) mask[width + x] = mask[4 * width + x] = 1;
    for (let y = 2; y <= 3; y += 1)
      mask[y * width + 1] = mask[y * width + 4] = 1;
    const result = walkSkeleton(mask, width, height, 0);
    expect(result.stats).toEqual({ endpoints: 0, junctions: 0, cycles: 1 });
    expect(result.subpaths).toHaveLength(1);
    expect(result.subpaths[0].closed).toBe(true);
  });
});

describe("black and white tracing", () => {
  test.each(["minority", "left"] as const)(
    "traces a prepared mask identically with %s turns",
    (turnPolicy) => {
      const width = 12;
      const height = 10;
      const dark = (x: number, y: number) =>
        x >= 2 &&
        x < 9 &&
        y >= 1 &&
        y < 8 &&
        !(x >= 4 && x < 6 && y >= 3 && y < 6);
      const pixels = rgba(width, height, (x, y) =>
        dark(x, y) ? [0, 0, 0, 255] : [255, 255, 255, 255],
      );
      const mask = new Uint8Array(width * height);
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
          mask[y * width + x] = dark(
            turnPolicy === "left" ? width - 1 - x : x,
            y,
          )
            ? 1
            : 0;
      const config = options({ turnPolicy, backgroundColor: "#ffffff" });
      expect(traceBlackAndWhiteMask(mask, width, height, config)).toEqual(
        traceBlackAndWhite(pixels, width, height, config),
      );
      expect(() =>
        traceBlackAndWhiteMask(mask.subarray(1), width, height, config),
      ).toThrow(/mask size/);
    },
  );
  test("returns compound even-odd geometry for a dark ring", () => {
    const pixels = rgba(12, 12, (x, y) => {
      const dark =
        x >= 2 &&
        x <= 9 &&
        y >= 2 &&
        y <= 9 &&
        !(x >= 4 && x <= 7 && y >= 4 && y <= 7);
      return dark ? [0, 0, 0, 255] : [255, 255, 255, 255];
    });
    const result = traceBlackAndWhite(pixels, 12, 12, options());
    expect(result.shapes).toHaveLength(1);
    expect(result.shapes[0].fillRule).toBe("evenodd");
    expect(result.shapes[0].subpaths.length).toBeGreaterThanOrEqual(2);
  });

  test("emits a real background shape before foreground geometry", () => {
    const pixels = rgba(4, 4, () => [0, 0, 0, 255]);
    const result = traceBlackAndWhite(
      pixels,
      4,
      4,
      options({ backgroundColor: "#ffffff" }),
    );
    expect(result.shapes[0]).toMatchObject({
      id: "bw-background",
      fill: "#ffffff",
    });
    const commands = result.shapes[0].subpaths[0].commands;
    expect(commands[commands.length - 1].type).toBe("Z");
  });
});
