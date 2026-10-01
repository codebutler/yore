import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("./executor-worker.ts", import.meta.url), "utf8");
const host = readFileSync(
  new URL("../../sdk/platform/renderer/dom/vendors/executor-worker-host.ts", import.meta.url),
  "utf8",
);

test("Executor worker delegates Emscripten host compatibility to platform", () => {
  expect(worker).toContain("installExecutorWorkerHost");
  expect(worker).toContain("executorHost.dispatchInput(msg)");
  expect(worker).not.toMatch(/self\.(document|window|screen|AudioContext)/);
  expect(worker).not.toMatch(/makeDomTarget|makeStyle|wrapCanvas|inject(Mouse|Key)/);
  expect(worker).not.toMatch(/querySelector|createElement|getBoundingClientRect|classList/);
  expect(worker).not.toContain("new OffscreenCanvas");
});

test("Executor platform host preserves the worker audio message shape", () => {
  expect(host).toContain('type: "audio", sampleRate, bufferSize, channels: planar');
  expect(host).not.toMatch(/type: "audio"[^\n]*channels, planar/);
});
