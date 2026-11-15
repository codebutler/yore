import { expect, test } from "bun:test";
import { bindModuleWorkerFactory } from "./make-worker.ts";
import type { ModuleWorker } from "./make-worker.ts";
import { browserPixelEncoding } from "./browser-pixel-encoding.ts";

class EncodingWorker extends EventTarget implements ModuleWorker {
  onmessage: Worker["onmessage"] = null;
  onmessageerror: Worker["onmessageerror"] = null;
  onerror: Worker["onerror"] = null;
  terminations = 0;
  postFailure: { readonly reason: unknown } | null = null;
  constructor(readonly stop: () => void | Promise<void>) {
    super();
  }
  postMessage(_message: unknown, _options?: Transferable[] | StructuredSerializeOptions): void {
    if (this.postFailure) throw this.postFailure.reason;
  }
  terminate(): void | Promise<void> {
    this.terminations++;
    return this.stop();
  }
  reply(data: { blob?: Blob; error?: string }): void {
    const handler = this.onmessage;
    if (!handler) throw new Error("Encoding handler was not installed");
    handler.call(this, new MessageEvent("message", { data }));
  }
}
const pixels = { width: 1, height: 1, data: new Uint8ClampedArray([12, 34, 56, 255]) };

test("browser encoding retains synchronous termination and settlement order", async () => {
  const order: string[] = [];
  const worker = new EncodingWorker(() => {
    order.push("terminate");
  });
  const release = bindModuleWorkerFactory(() => worker);
  try {
    const expected = new Blob([new Uint8Array([1])], { type: "image/png" });
    const pending = browserPixelEncoding.encodePixels(pixels, { type: "image/png" });
    worker.reply({ blob: expected });
    void pending.then(() => {
      order.push("settled");
    });
    queueMicrotask(() => {
      order.push("marker");
    });
    expect(order).toEqual(["terminate"]);
    expect(await pending).toBe(expected);
    expect(order).toEqual(["terminate", "settled", "marker"]);
    expect(worker.terminations).toBe(1);
  } finally {
    await release();
  }
});

test("encoding waits for asynchronous retirement and terminates only once", async () => {
  const stopped = Promise.withResolvers<undefined>();
  const worker = new EncodingWorker(() => stopped.promise);
  const release = bindModuleWorkerFactory(() => worker);
  try {
    const expected = new Blob([]);
    const pending = browserPixelEncoding.encodePixels(pixels, { type: "image/png" });
    const observation = { settled: false };
    void pending.then(() => {
      observation.settled = true;
    });
    worker.reply({ blob: expected });
    worker.reply({ error: "late duplicate" });
    await Promise.resolve();
    expect(observation.settled).toBe(false);
    expect(worker.terminations).toBe(1);
    stopped.resolve(undefined);
    expect(await pending).toBe(expected);
    expect(observation.settled).toBe(true);
  } finally {
    await release();
  }
});

test("successful encoding preserves the exact asynchronous cleanup failure", async () => {
  const failure = new Error("termination marker");
  const worker = new EncodingWorker(() => Promise.reject(failure));
  const release = bindModuleWorkerFactory(() => worker);
  try {
    const pending = browserPixelEncoding.encodePixels(pixels, { type: "image/png" });
    worker.reply({ blob: new Blob([]) });
    let caught: unknown;
    try {
      await pending;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
    expect(worker.terminations).toBe(1);
  } finally {
    await release();
  }
});

test("encoding retains the original thrown identity and aggregates cleanup failure", async () => {
  const operation = { marker: "post failure" };
  const cleanup = new Error("cleanup failure");
  for (const failsCleanup of [false, true]) {
    const worker = new EncodingWorker(() => {
      if (failsCleanup) throw cleanup;
    });
    worker.postFailure = { reason: operation };
    const release = bindModuleWorkerFactory(() => worker);
    try {
      let caught: unknown;
      try {
        await browserPixelEncoding.encodePixels(pixels, { type: "image/png" });
      } catch (error) {
        caught = error;
      }
      if (failsCleanup) {
        expect(caught).toBeInstanceOf(AggregateError);
        if (!(caught instanceof AggregateError)) throw new Error("Missing aggregate");
        expect(caught.errors).toEqual([operation, cleanup]);
      } else expect(caught).toBe(operation);
      expect(worker.terminations).toBe(1);
    } finally {
      await release();
    }
  }
});
