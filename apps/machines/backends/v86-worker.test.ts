import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("./v86-worker.ts", import.meta.url), "utf8");
const host = readFileSync(
  new URL("../../../sdk/platform/renderer/dom/vendors/v86-worker-host.ts", import.meta.url),
  "utf8",
);

test("v86 worker delegates vendor compatibility and rendering to the platform", () => {
  expect(worker).toContain("installV86WorkerHost");
  expect(worker).toContain("v86Host.createEmulator");
  expect(worker).toContain(".captureFrame(surface)");
  expect(worker).not.toMatch(
    /self\.(document|window|screen|AudioContext|V86)|new OffscreenCanvas|createImageBitmap|importScripts/,
  );
  expect(worker).not.toMatch(
    /fakeEl|wrapCanvas|installShims|rectFor|querySelector|createElement|createElementNS|getBoundingClientRect|classList|matchMedia|addEventListener|removeEventListener|dispatchEvent/,
  );
  expect(worker).not.toMatch(/@ts-nocheck|\bunknown\b|:\s*object\b/);
});

test("v86 host keeps the canvas value opaque and preserves pixel transfer", () => {
  expect(host).toContain("export interface V86CanvasCapability");
  expect(host).not.toMatch(/V86CanvasCapability\s*=\s*OffscreenCanvas/);
  expect(host).not.toMatch(/V86CanvasCapability\s+extends\s+OffscreenCanvas/);
  expect(host).toContain("captureFrame(canvas: V86CanvasCapability)");
  expect(host).toContain("context.getImageData(0, 0, width, height).data");
});
