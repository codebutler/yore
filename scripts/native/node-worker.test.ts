import { expect, test } from "bun:test";
import { Worker } from "node:worker_threads";
import { nodeWorker, nodeWorkerScope } from "./node-worker.ts";
import { workerService } from "../../sdk/platform/host-worker.ts";
import type { Request, Response } from "./node-worker.fixture.ts";

function createWorker() {
  return nodeWorker<Request, Response>(
    new Worker(new URL("./node-worker.fixture.ts", import.meta.url)),
  );
}

test("node transport transfers buffers, removes listeners and awaits service teardown", async () => {
  const service = workerService<Request, Response>("node transport fixture");
  const release = service.bind(createWorker);
  const owned = service.create();
  let removed = 0;
  owned.worker.onMessage(() => {
    removed++;
  })();
  let exits = 0;
  owned.worker.onExit(() => {
    exits++;
  });
  try {
    const response = new Promise<Response>((resolve, reject) => {
      owned.worker.onMessage(resolve);
      owned.worker.onError(reject);
    });
    const bytes = new Uint8Array([1, 2, 3]);
    owned.worker.postMessage({ type: "bytes", bytes }, [bytes.buffer]);
    expect(bytes.byteLength).toBe(0);
    expect([...(await response).bytes]).toEqual([42, 2, 3]);
    expect(removed).toBe(0);
  } finally {
    await release();
  }
  expect(exits).toBe(1);
  expect(owned.signal.aborted).toBe(true);
  expect(() => {
    owned.worker.postMessage({ type: "close" });
  }).toThrow("exited");
  owned.worker.onExit(() => {
    exits++;
  });
  expect(exits).toBe(2);
});

test("node natural exit retires the transport and reports late exit subscribers", async () => {
  const worker = createWorker();
  const exited = new Promise<void>((resolve) => worker.onExit(resolve));
  try {
    worker.postMessage({ type: "close" });
    await exited;
    expect(() => {
      worker.postMessage({ type: "close" });
    }).toThrow("exited");
    let late = 0;
    worker.onExit(() => {
      late++;
    });
    expect(late).toBe(1);
  } finally {
    await worker.terminate();
  }
});

test("node termination is idempotent and refuses posts before it settles", async () => {
  const worker = createWorker();
  const closing = worker.terminate();
  expect(worker.terminate()).toBe(closing);
  expect(() => {
    worker.postMessage({ type: "close" });
  }).toThrow("exited");
  await closing;
  expect(worker.terminate()).toBe(closing);
});

test("node worker forwards a real uncaught error before the thread exits", async () => {
  const worker = createWorker();
  const failure = new Promise<unknown>((resolve) => worker.onError(resolve));
  const exited = new Promise<void>((resolve) => worker.onExit(resolve));
  try {
    worker.postMessage({ type: "fail" });
    const error = await failure;
    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error && error.message).toContain("node worker fixture failure");
    await exited;
  } finally {
    await worker.terminate();
  }
});

test("node scope refuses construction outside a worker", () => {
  expect(() => nodeWorkerScope<Request, Response>()).toThrow("parent port unavailable");
});
