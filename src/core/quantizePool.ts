import type { BandQuantizer } from "./bandQuantize";
import type { ColorQuantization, PaletteColor } from "./colorTrace";
import { WorkerScheduler, type WorkerLease } from "./workerScheduler";
import type { WorkerConversionOptions } from "./vectorDocument";

export type QuantizeCommand = { id: number } & (
  | { type: "init"; pixels: ArrayBuffer }
  | { type: "round" | "finish"; palette: PaletteColor[] }
  | { type: "quantize"; pixels: ArrayBuffer; options: WorkerConversionOptions }
);

type QuantizeReply = { id: number } & (
  | { type: "ready" }
  | { type: "sums"; sums: Float64Array }
  | { type: "labels"; labels: Uint8Array }
  | ({ type: "quantized" } & ColorQuantization)
  | { type: "error"; error: string }
);

const request = <Kind extends QuantizeReply["type"]>(
  worker: WorkerLease<QuantizeReply>,
  command: QuantizeCommand,
  expected: Kind,
  transfer: Transferable[] = [],
) =>
  worker.request(command, transfer, (reply) => {
    if (reply.id !== command.id) return undefined;
    if (reply.type === "error") throw new Error(reply.error);
    if (reply.type !== expected)
      throw new Error("Unexpected quantize worker response");
    return reply as Extract<QuantizeReply, { type: Kind }>;
  });

export class QuantizeWorkerPool {
  private readonly scheduler: WorkerScheduler<QuantizeReply>;
  private sequence = 0;

  constructor(size: number) {
    this.scheduler = new WorkerScheduler(
      size,
      () =>
        new Worker(new URL("../workers/quantize.worker.ts", import.meta.url), {
          type: "module",
        }),
    );
  }

  quantizeImage(
    pixels: Uint8ClampedArray,
    options: WorkerConversionOptions,
    signal?: AbortSignal,
  ): Promise<ColorQuantization> {
    return this.scheduler.run(
      1,
      async ([worker]) => {
        const input = new Uint8Array(pixels).buffer;
        const { labels, palette } = await request(
          worker,
          { type: "quantize", id: ++this.sequence, pixels: input, options },
          "quantized",
          [input],
        );
        return { labels, palette };
      },
      signal,
    );
  }

  withBands<T>(
    slices: Uint8ClampedArray[],
    work: (bands: BandQuantizer[]) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.scheduler.run(
      slices.length,
      async (workers) => {
        const bands = await Promise.all(
          workers.map(async (worker, index) => {
            const pixels = new Uint8Array(slices[index]).buffer;
            const id = ++this.sequence;
            await request(worker, { type: "init", id, pixels }, "ready", [
              pixels,
            ]);
            return {
              round: async (palette: PaletteColor[]) =>
                (await request(worker, { type: "round", id, palette }, "sums"))
                  .sums,
              finish: async (palette: PaletteColor[]) =>
                (
                  await request(
                    worker,
                    { type: "finish", id, palette },
                    "labels",
                  )
                ).labels,
            };
          }),
        );
        return work(bands);
      },
      signal,
    );
  }

  dispose(): void {
    this.scheduler.dispose();
  }
}

let sharedPool: QuantizeWorkerPool | undefined;
export const getQuantizeWorkerPool = () =>
  (sharedPool ??= new QuantizeWorkerPool(
    Math.max(1, Math.min(4, navigator.hardwareConcurrency || 4)),
  ));
