import type {
  AssembleColorWorkerRequest,
  ConversionProgress,
  VectorDocument,
  VectorWorkerRequest,
  VectorWorkerResponse,
} from "./vectorDocument";
import { WorkerScheduler } from "./workerScheduler";

type Payload<Request> = Omit<Request, "version" | "jobId">;
export type WorkPayload =
  Payload<VectorWorkerRequest> | Payload<AssembleColorWorkerRequest>;

type Complete = Extract<VectorWorkerResponse, { type: "complete" }>;
export type WorkResult = Omit<
  Complete,
  "type" | "version" | "jobId" | "publishedAt" | "document"
> & {
  document?: VectorDocument;
  deliveryMs: number;
};

export class VectorWorkerPool {
  private readonly scheduler: WorkerScheduler<VectorWorkerResponse>;

  constructor(
    size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)),
  ) {
    this.scheduler = new WorkerScheduler(
      size,
      () =>
        new Worker(new URL("../workers/vectorize.worker.ts", import.meta.url), {
          type: "module",
        }),
    );
  }

  async run(
    payload: WorkPayload,
    meta: {
      jobId: string;
      priority: "interactive" | "batch";
      signal?: AbortSignal;
      onProgress?: (progress: ConversionProgress) => void;
    },
  ): Promise<WorkResult> {
    const { jobId, priority, signal, onProgress } = meta;
    const message: VectorWorkerRequest | AssembleColorWorkerRequest = {
      ...payload,
      jobId,
      version: 1,
    };
    const response = await this.scheduler.run(
      1,
      ([worker]) =>
        worker.request(
          message,
          [message.type === "convert" ? message.pixels : message.labels],
          (reply) => {
            if (reply.jobId !== jobId) return undefined;
            if (reply.type !== "progress") return reply;
            onProgress?.({ jobId, ...reply.progress });
            return undefined;
          },
        ),
      signal,
      priority === "interactive",
    );
    if (response.type === "error") throw new Error(response.error);
    const { document, publishedAt } = response;
    const deliveryMs = Math.max(
      0,
      performance.timeOrigin + performance.now() - publishedAt,
    );
    try {
      return {
        content: response.content,
        outputPaths: response.outputPaths,
        diagnostics: response.diagnostics,
        vectorizeMs: response.vectorizeMs,
        quantizeMs: response.quantizeMs,
        serializeMs: response.serializeMs,
        optimizeMs: response.optimizeMs,
        deliveryMs,
        document:
          typeof document === "string"
            ? (JSON.parse(document) as VectorDocument)
            : document,
      };
    } catch {
      throw new Error("Vector worker returned unreadable geometry");
    }
  }

  dispose(): void {
    this.scheduler.dispose();
  }
}

let sharedPool: VectorWorkerPool | undefined;
export const getVectorWorkerPool = () =>
  (sharedPool ??= new VectorWorkerPool());
