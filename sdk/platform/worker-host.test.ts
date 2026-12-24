import { expect, test } from "bun:test";
import { bindWorkerHost, workerHost } from "./worker-host.ts";
import { nativeWorkerHost } from "./native/worker-host.ts";

test("workers require an explicit host and binding disposal is idempotent", async () => {
  expect(() => workerHost()).toThrow("not bound");
  const first = bindWorkerHost(nativeWorkerHost);
  const firstScope = workerHost();
  expect(() => bindWorkerHost(nativeWorkerHost)).toThrow("already bound");
  await first();
  expect(() => workerHost()).toThrow("not bound");
  expect(() => firstScope.createModuleWorker(new URL("./unused.ts", import.meta.url))).toThrow(
    "released",
  );
  const second = bindWorkerHost(nativeWorkerHost);
  const secondScope = workerHost();
  try {
    await first();
    expect(workerHost()).toBe(secondScope);
  } finally {
    await second();
  }
});

test("a thread that is abandoned keeps nobody waiting for its end", async () => {
  let isEnded = false;
  // (Bun's: it says when it is over, and this one never is.)
  const worker = Object.assign(new EventTarget(), {
    threadId: 1,
    onmessage: null,
    onerror: null,
    terminate() {
      isEnded = true;
    },
  });
  const release = bindWorkerHost({ createModuleWorker: () => worker as unknown as Worker });
  const owned = workerHost().createModuleWorker(new URL("./unused.ts", import.meta.url));
  owned.abandon();
  expect([isEnded, owned.signal.aborted]).toEqual([true, true]);
  await owned.dispose();
  await release();
});
