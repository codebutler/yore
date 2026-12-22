import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  nodeStyleWorker,
  startEmscriptenNodePthreadsAsWebWorkers,
} from "./emscripten-node-pthreads.ts";

// A pthread the way Emscripten's Node-capable glue writes one: it bridges
// `parentPort` only when the thread has no global `postMessage`, then answers
// on the global `onmessage`.
const PTHREAD = `
const threads = require("node:worker_threads");
if (!globalThis.postMessage) {
  threads.parentPort.on("message", (data) => globalThis.onmessage?.({ data }));
  globalThis.postMessage = (data) => threads.parentPort.postMessage(data);
}
globalThis.onmessage = (event) => postMessage({ cmd: "loaded", n: event.data.n, workerData: threads.workerData });
`;

const dir = mkdtempSync(join(tmpdir(), "emscripten-pthreads-"));
const script = join(dir, "pthread.cjs");
writeFileSync(script, PTHREAD);
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

type Threads = { Worker: new (url: string, options?: object) => NodeStyle };
type NodeStyle = {
  onmessage: ((event: { data: unknown }) => void) | null;
  on(event: string, listener: (value: unknown) => void): unknown;
  postMessage(data: unknown): void;
  terminate(): unknown;
};

describe("Emscripten pthreads under Bun", () => {
  test("a pthread started through node:worker_threads gets its load message, once", async () => {
    const threads = process.getBuiltinModule("node:worker_threads") as unknown as Threads;
    const original = threads.Worker;
    try {
      expect(startEmscriptenNodePthreadsAsWebWorkers()).toBe(true);
      const worker = new threads.Worker(script, { workerData: "pool" });
      const replies: unknown[] = [];
      // The glue sets both and forwards one to the other.
      worker.onmessage = (event) => replies.push(event.data);
      worker.on("message", (data) => worker.onmessage?.({ data }));
      worker.postMessage({ cmd: "load", n: 7 });
      for (let i = 0; i < 100 && replies.length === 0; i++) await Bun.sleep(10);
      await Bun.sleep(30);
      void worker.terminate();
      expect(replies).toEqual([{ cmd: "loaded", n: 7, workerData: "pool" }]);
    } finally {
      Reflect.set(threads, "Worker", original);
    }
  });
});

// The real Worker's `onmessage`/`onerror` are prototype accessors; the fake
// keeps the handler they set and delivers to it, as the browser engine does.
class FakeWorker {
  #message: ((event: { data: unknown }) => unknown) | null = null;
  #error: ((event: { error?: unknown; message: string }) => unknown) | null = null;
  get onmessage() {
    return this.#message;
  }
  set onmessage(handler) {
    this.#message = handler;
  }
  get onerror() {
    return this.#error;
  }
  set onerror(handler) {
    this.#error = handler;
  }
  deliver(data: unknown) {
    this.#message?.({ data });
  }
  fail(error: unknown) {
    this.#error?.({ error, message: String(error) });
  }
}

type Fake = NodeStyle & { deliver(data: unknown): void; fail(error: unknown): void };

describe("nodeStyleWorker", () => {
  const Style = nodeStyleWorker(FakeWorker as unknown as typeof Worker);
  const make = () => new Style("w.js") as unknown as Fake;

  test("calls onmessage while no on() listener is registered", () => {
    const worker = make();
    const seen: unknown[] = [];
    worker.onmessage = (event) => seen.push(event.data);
    worker.deliver(1);
    expect(seen).toEqual([1]);
  });

  test("routes to on() listeners instead of onmessage once one is registered", () => {
    const worker = make();
    const viaProperty: unknown[] = [];
    const viaOn: unknown[] = [];
    worker.onmessage = (event) => viaProperty.push(event.data);
    worker.on("message", (data) => viaOn.push(data));
    worker.deliver(2);
    expect(viaOn).toEqual([2]);
    expect(viaProperty).toEqual([]);
  });

  test("hands on('error') the error itself", () => {
    const worker = make();
    const errors: unknown[] = [];
    worker.on("error", (error) => errors.push(error));
    const failure = new Error("trap");
    worker.fail(failure);
    expect(errors).toEqual([failure]);
  });

  test("refuses a Node event it does not carry", () => {
    expect(() => make().on("exit", () => {})).toThrow(TypeError);
  });
});
