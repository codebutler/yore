import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("./scummvm-worker.ts", import.meta.url), "utf8");
const host = readFileSync(
  new URL("../../sdk/platform/renderer/dom/vendors/scummvm-worker-host.ts", import.meta.url),
  "utf8",
);

test("ScummVM worker delegates vendored host compatibility to the platform", () => {
  expect(worker).toContain("installScummWorkerHost");
  expect(worker).toContain("host.dispatchInput(m)");
  expect(worker).not.toMatch(/self\.(document|window|screen|AudioContext|Audio)/);
  expect(worker).not.toMatch(
    /makeDomTarget|makeFakeAudioContext|inputEvent|querySelector|createElement|createElementNS|getBoundingClientRect|classList|matchMedia|addEventListener/,
  );
  expect(worker).not.toContain("new OffscreenCanvas");
  expect(worker).not.toContain("@ts-nocheck");
  expect(worker).not.toMatch(/\bunknown\b|:\s*object\b/);
});

test("ScummVM host keeps native compatibility behind an opaque canvas value", () => {
  expect(host).toContain("export interface ScummCanvasCapability");
  expect(host).not.toMatch(/ScummCanvasCapability\s*=\s*OffscreenCanvas/);
  expect(host).not.toMatch(/ScummCanvasCapability\s+extends\s+OffscreenCanvas/);
  expect(host).not.toMatch(/canvas\([^)]*:\s*(object|unknown)/);
  expect(host).toContain(
    'type: "audio", sampleRate: AUDIO_SAMPLE_RATE, bufferSize, channels: planar',
  );
});
