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
  expect(() => owned.worker.postMessage({ bytes: new Uint8Array() })).toThrow("exited");
  let lateExits = 0;
  owned.worker.onExit(() => {
    lateExits++;
  });
  expect(lateExits).toBe(1);
});
