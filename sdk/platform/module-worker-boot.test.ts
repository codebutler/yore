import { expect, test } from "bun:test";
import { bindModuleWorkerBlobBoot, moduleWorkersBootThroughBlob } from "./module-worker-boot.ts";

test("module workers boot through a Blob only while a host that needs it says so", () => {
  expect(moduleWorkersBootThroughBlob()).toBe(false);
  let controlled = true;
  const release = bindModuleWorkerBlobBoot(() => controlled);
  try {
    expect(moduleWorkersBootThroughBlob()).toBe(true);
    // Asked each time: a page the service worker stops controlling loads directly.
    controlled = false;
    expect(moduleWorkersBootThroughBlob()).toBe(false);
    expect(() => bindModuleWorkerBlobBoot(() => true)).toThrow("already bound");
  } finally {
    release();
  }
  expect(moduleWorkersBootThroughBlob()).toBe(false);
});
