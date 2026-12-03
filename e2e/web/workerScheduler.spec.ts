import { expect, test } from "@playwright/test";
import type {
  WorkerLease,
  WorkerScheduler,
} from "../../src/core/workerScheduler";

test("real worker slots recover from cancellation and a rejected transfer", async ({
  page,
}) => {
  await page.goto("/");
  const result = await page.evaluate(async () => {
    type Reply = { type: string; id: number };
    const source = "/src/core/workerScheduler.ts";
    const { WorkerScheduler: Scheduler } = (await import(source)) as {
      WorkerScheduler: typeof WorkerScheduler;
    };
    const pool = new Scheduler<Reply>(
      2,
      () => new Worker("/src/workers/quantize.worker.ts", { type: "module" }),
    );
    let id = 0;
    const initialize = (
      worker: WorkerLease<Reply>,
      buffer = new ArrayBuffer(4),
    ) => {
      const requestId = ++id;
      return worker.request(
        { type: "init", pixels: buffer, id: requestId },
        [buffer],
        (reply) => (reply.id === requestId ? reply.type : undefined),
      );
    };
    const errorName = (error: unknown) => (error as Error).name;
    const gate = Promise.withResolvers<void>();
    const acquired = Promise.withResolvers<void>();
    const order: string[] = [];
    try {
      const active = pool.run(2, async (workers) => {
        acquired.resolve();
        await gate.promise;
        return Promise.all(workers.map((worker) => initialize(worker)));
      });
      await acquired.promise;
      const stopWaiting = new AbortController();
      const cancelled = pool
        .run(2, async () => "unexpected reservation", stopWaiting.signal)
        .catch(errorName);
      const batch = pool.run(
        1,
        async ([worker]) => {
          order.push("batch");
          return initialize(worker);
        },
        undefined,
        false,
      );
      const preview = pool.run(2, async (workers) => {
        order.push("interactive");
        return Promise.all(workers.map((worker) => initialize(worker)));
      });
      stopWaiting.abort();
      gate.resolve();
      const [first, aborted, next, last] = await Promise.all([
        active,
        cancelled,
        preview,
        batch,
      ]);

      const transferred = new ArrayBuffer(4);
      structuredClone(transferred, { transfer: [transferred] });
      const transferError = await pool
        .run(1, ([worker]) => initialize(worker, transferred))
        .catch(errorName);

      const stopActive = new AbortController();
      const interrupted = await pool
        .run(
          1,
          ([worker]) => {
            const request = initialize(worker);
            stopActive.abort();
            return request;
          },
          stopActive.signal,
        )
        .catch(errorName);
      const recovered = await pool.run(2, (workers) =>
        Promise.all(workers.map((worker) => initialize(worker))),
      );
      return {
        first,
        aborted,
        next,
        last,
        transferError,
        interrupted,
        recovered,
        order,
      };
    } finally {
      gate.resolve();
      pool.dispose();
    }
  });
  expect(result).toEqual({
    first: ["ready", "ready"],
    aborted: "AbortError",
    next: ["ready", "ready"],
    last: "ready",
    transferError: "DataCloneError",
    interrupted: "AbortError",
    recovered: ["ready", "ready"],
    order: ["interactive", "batch"],
  });
});
