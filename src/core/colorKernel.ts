import compiledBytes from "./native/colorComponentsWasmBytes";
import { paletteDifferences, type ComponentMerger } from "./colorComponents";

interface Kernel extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  svgx_alloc(size: number): number;
  svgx_free(address: number): void;
  svgx_merge(
    labels: number,
    width: number,
    height: number,
    scores: number,
    paletteSize: number,
    budget: number,
    minimumArea: number,
    counts: number,
  ): number;
}

let compiled: WebAssembly.Module | undefined;
let instance: Kernel | undefined;

function getKernel(): Kernel {
  if (instance) return instance;
  if (!compiled) {
    compiled = new WebAssembly.Module(
      Uint8Array.from(atob(compiledBytes), (byte) => byte.charCodeAt(0)),
    );
  }
  // The libc reactor has no access to host files or clocks.
  const exports = new WebAssembly.Instance(compiled, {
    wasi_snapshot_preview1: {
      clock_time_get: () => 52,
      fd_close: () => 8,
      fd_seek: () => 8,
      fd_write: () => 8,
    },
  }).exports as Kernel;
  exports._initialize();
  instance = exports;
  return exports;
}

export const mergeComponentsToBudget: ComponentMerger = (
  labels,
  width,
  height,
  palette,
  budget,
  minimumArea = 1,
) => {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    labels.length !== width * height ||
    labels.length > 0x7fffffff ||
    palette.length < 1 ||
    palette.length > 255
  ) {
    throw new Error("Invalid input to the color-component kernel");
  }
  const kernel = getKernel();
  const differences = paletteDifferences(palette);
  const scoresOffset =
    Math.ceil(labels.length / Float64Array.BYTES_PER_ELEMENT) *
    Float64Array.BYTES_PER_ELEMENT;
  const scoresLength = differences.length * Float64Array.BYTES_PER_ELEMENT;
  const address = kernel.svgx_alloc(scoresOffset + scoresLength + 8);
  if (!address)
    throw new Error("Could not allocate memory for the color-component kernel");
  const scores = address + scoresOffset;
  const counts = scores + scoresLength;
  let reusable = true;
  try {
    new Uint8Array(kernel.memory.buffer, address, labels.length).set(labels);
    new Float64Array(kernel.memory.buffer, scores, differences.length).set(
      differences,
    );
    const success = kernel.svgx_merge(
      address,
      width,
      height,
      scores,
      palette.length,
      Math.min(Math.floor(budget), 0x7fffffff),
      Math.min(Math.ceil(minimumArea), 0x7fffffff),
      counts,
    );
    if (!success)
      throw new Error("The color-component kernel could not process the image");
    const [initial, remaining] = new Int32Array(
      kernel.memory.buffer,
      counts,
      2,
    );
    const merged = initial - remaining;
    return {
      labels: merged
        ? new Uint8Array(kernel.memory.buffer, address, labels.length).slice()
        : labels,
      initial,
      remaining,
      merged,
    };
  } catch (error) {
    // A trap can unwind the call before C++ releases its allocations.
    if (error instanceof WebAssembly.RuntimeError) {
      reusable = false;
      instance = undefined;
    }
    throw error;
  } finally {
    if (reusable) kernel.svgx_free(address);
    // Workers live across jobs. Allow unusually large heaps to be reclaimed.
    if (kernel.memory.buffer.byteLength > 64 * 1024 * 1024)
      instance = undefined;
  }
};
