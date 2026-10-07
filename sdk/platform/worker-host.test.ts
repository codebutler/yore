import { expect, test } from "bun:test";
import { bindWorkerHost, workerHost } from "./worker-host.ts";
import { nativeWorkerHost } from "./native/worker-host.ts";

test("workers require an explicit host and binding disposal is idempotent", () => {
  expect(() => workerHost()).toThrow("not bound");
  const first = bindWorkerHost(nativeWorkerHost);
  expect(workerHost()).toBe(nativeWorkerHost);
  expect(() => bindWorkerHost(nativeWorkerHost)).toThrow("already bound");
  first();
  expect(() => workerHost()).toThrow("not bound");
  const second = bindWorkerHost(nativeWorkerHost);
  try {
    first();
    expect(workerHost()).toBe(nativeWorkerHost);
  } finally {
    second();
  }
});
