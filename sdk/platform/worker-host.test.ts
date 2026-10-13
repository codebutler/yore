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
