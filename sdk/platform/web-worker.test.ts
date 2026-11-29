import { expect, test } from "bun:test";
import { webWorker } from "./web-worker.ts";
import { workerService } from "./host-worker.ts";

type Message = { bytes: Uint8Array<ArrayBuffer> };
test("Bun worker adapter transfers typed buffers, unsubscribes and awaits real thread exit", async () => {
  const service = workerService<Message, Message>("transfer fixture");
  const release = service.bind(() =>
    webWorker(new Worker(new URL("./web-worker.fixture.ts", import.meta.url), { type: "module" })),
  );
  const owned = service.create();
  let removed = 0;
  const off = owned.worker.onMessage(() => {
    removed++;
  });
  off();
  let exits = 0;
  owned.worker.onExit(() => {
    exits++;
  });
  const response = new Promise<Message>((resolve, reject) => {
    owned.worker.onMessage(resolve);
    owned.worker.onError(reject);
  });
  try {
    const bytes = new Uint8Array([1, 2, 3]);
    owned.worker.postMessage({ bytes }, [bytes.buffer]);
    expect(bytes.byteLength).toBe(0);
    expect([...(await response).bytes]).toEqual([42, 2, 3]);
    expect(removed).toBe(0);
  } finally {
    await release();
  }
  expect(exits).toBe(1);
  expect(owned.signal.aborted).toBe(true);
  expect(() => {
    owned.worker.postMessage({ bytes: new Uint8Array() });
  }).toThrow("exited");
  let lateExits = 0;
  owned.worker.onExit(() => {
    lateExits++;
  });
  expect(lateExits).toBe(1);
});

test("worker errors retain the host error value and message-only errors remain useful", async () => {
  const raw = new Worker(new URL("./web-worker.fixture.ts", import.meta.url), { type: "module" });
  const worker = webWorker<Message, Message>(raw);
  const received: unknown[] = [];
  worker.onError((error) => received.push(error));
  try {
    const failure = { failed: "exact identity" };
    raw.dispatchEvent(
      new ErrorEvent("error", { error: failure, message: "wrapped", cancelable: true }),
    );
    raw.dispatchEvent(new ErrorEvent("error", { message: "message only", cancelable: true }));
    expect(received[0]).toBe(failure);
    expect(received[1]).toEqual(new Error("message only"));
  } finally {
    await worker.terminate();
  }
});

test("concrete serialization keeps post failures and the same retirement guard", async () => {
  const raw = new Worker(new URL("./web-worker.fixture.ts", import.meta.url), { type: "module" });
  const failure = new Error("serialization failed");
  let posts = 0;
  let fail = true;
  const worker = webWorker<Message, Message>(raw, (message, transfer) => {
    posts++;
    if (fail) throw failure;
    raw.postMessage(message, [...transfer]);
  });
  const bytes = new Uint8Array([1, 2, 3]);
  try {
    expect(() => {
      worker.postMessage({ bytes }, [bytes.buffer]);
    }).toThrow(failure);
    expect(bytes.byteLength).toBe(3);
    fail = false;
    const response = new Promise<Message>((resolve, reject) => {
      worker.onMessage(resolve);
      worker.onError(reject);
    });
    worker.postMessage({ bytes }, [bytes.buffer]);
    expect(bytes.byteLength).toBe(0);
    expect([...(await response).bytes]).toEqual([42, 2, 3]);
    const closing = worker.terminate();
    expect(worker.terminate()).toBe(closing);
    expect(() => {
      worker.postMessage({ bytes: new Uint8Array() });
    }).toThrow("exited");
    expect(posts).toBe(2);
    await closing;
    expect(() => {
      worker.postMessage({ bytes: new Uint8Array() });
    }).toThrow("exited");
    expect(posts).toBe(2);
  } finally {
    await worker.terminate();
  }
});
