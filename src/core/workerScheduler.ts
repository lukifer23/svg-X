export const conversionAborted = () =>
  new DOMException("Conversion cancelled", "AbortError");

export interface WorkerLease<Reply> {
  request<T>(
    message: object,
    transfer: Transferable[],
    receive: (message: Reply) => T | undefined,
  ): Promise<T>;
}

class WorkerSlot<Reply> {
  busy = false;
  private closed = false;
  private worker?: Worker;
  private rejectPending?: (reason: unknown) => void;

  constructor(private readonly createWorker: () => Worker) {
    this.worker = this.open();
  }

  private open(): Worker {
    const worker = this.createWorker();
    const fail = (message: string) => {
      if (this.worker === worker) this.stop(new Error(message));
    };
    worker.onerror = (event) =>
      fail(event.message || "Conversion worker failed");
    worker.onmessageerror = () =>
      fail("Conversion worker returned invalid data");
    return worker;
  }

  stop(reason: unknown): void {
    const worker = this.worker;
    this.worker = undefined;
    worker?.terminate();
    this.rejectPending?.(reason);
  }

  close(reason: unknown): void {
    this.closed = true;
    this.stop(reason);
  }

  lease(signal?: AbortSignal): WorkerLease<Reply> {
    return {
      request: (message, transfer, receive) =>
        new Promise((resolve, reject) => {
          if (this.closed || signal?.aborted) {
            reject(conversionAborted());
            return;
          }
          if (this.rejectPending) {
            reject(new Error("Worker already has an active request"));
            return;
          }
          const worker = (this.worker ??= this.open());
          const cleanup = () => {
            worker.onmessage = null;
            this.rejectPending = undefined;
            signal?.removeEventListener("abort", onAbort);
          };
          const onAbort = () => this.stop(conversionAborted());
          this.rejectPending = (error) => {
            cleanup();
            reject(error);
          };
          worker.onmessage = (event: MessageEvent<Reply>) => {
            try {
              const result = receive(event.data);
              if (result === undefined) return;
              cleanup();
              resolve(result);
            } catch (error) {
              this.rejectPending?.(error);
            }
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          try {
            worker.postMessage(message, transfer);
          } catch (error) {
            this.rejectPending?.(error);
          }
        }),
    };
  }
}

interface Reservation<Reply> {
  count: number;
  interactive: boolean;
  resolve: (slots: WorkerSlot<Reply>[]) => void;
  reject: (reason: unknown) => void;
  detach: () => void;
}

/** A job holds its full reservation until every worker exchange is finished. */
export class WorkerScheduler<Reply> {
  private readonly slots: WorkerSlot<Reply>[];
  private readonly queue: Reservation<Reply>[] = [];
  private disposed = false;

  constructor(size: number, createWorker: () => Worker) {
    this.slots = Array.from(
      { length: size },
      () => new WorkerSlot(createWorker),
    );
  }

  async run<T>(
    count: number,
    work: (workers: WorkerLease<Reply>[]) => Promise<T>,
    signal?: AbortSignal,
    interactive = true,
  ): Promise<T> {
    const slots = await this.reserve(count, signal, interactive);
    try {
      if (this.disposed || signal?.aborted) throw conversionAborted();
      return await work(slots.map((slot) => slot.lease(signal)));
    } catch (error) {
      // A failed band can leave siblings in the middle of a round.
      for (const slot of slots) slot.stop(error);
      throw error;
    } finally {
      for (const slot of slots) slot.busy = false;
      this.dispatch();
    }
  }

  private reserve(
    count: number,
    signal: AbortSignal | undefined,
    interactive: boolean,
  ) {
    return new Promise<WorkerSlot<Reply>[]>((resolve, reject) => {
      if (this.disposed || signal?.aborted) {
        reject(conversionAborted());
        return;
      }
      if (!Number.isInteger(count) || count < 1 || count > this.slots.length) {
        reject(new Error(`Invalid worker reservation: ${count}`));
        return;
      }
      const cancel = () => {
        const index = this.queue.indexOf(request);
        if (index < 0) return;
        this.queue.splice(index, 1);
        request.detach();
        reject(conversionAborted());
        this.dispatch();
      };
      const request: Reservation<Reply> = {
        count,
        interactive,
        resolve,
        reject,
        detach: () => signal?.removeEventListener("abort", cancel),
      };
      signal?.addEventListener("abort", cancel, { once: true });
      const firstBatch = interactive
        ? this.queue.findIndex((job) => !job.interactive)
        : -1;
      if (firstBatch < 0) this.queue.push(request);
      else this.queue.splice(firstBatch, 0, request);
      this.dispatch();
    });
  }

  private dispatch(): void {
    while (!this.disposed && this.queue.length) {
      const request = this.queue[0];
      const available = this.slots
        .filter((slot) => !slot.busy)
        .slice(0, request.count);
      if (available.length < request.count) return;
      this.queue.shift();
      request.detach();
      for (const slot of available) slot.busy = true;
      request.resolve(available);
    }
  }

  dispose(): void {
    this.disposed = true;
    const reason = conversionAborted();
    for (const job of this.queue.splice(0)) {
      job.detach();
      job.reject(reason);
    }
    for (const slot of this.slots) slot.close(reason);
  }
}
