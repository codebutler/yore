import { expect, test } from "bun:test";
import { SkiaFrameProfiler } from "../../sdk/platform/renderer/skia-performance.ts";
import { claimBrowserCapture, collectFrames } from "./frame-capture.ts";

const sample = (start: number) => ({
  start,
  duration: 1,
  roots: 1,
  outcome: "presented" as const,
  phases: {},
  pictures: {},
  pictureRoots: {},
});
test("subscribed capture survives ring wrap and restores no profiler state of its own", () => {
  const profiler = new SkiaFrameProfiler(2);
  const capture = collectFrames(profiler);
  profiler.record(sample(0));
  profiler.enabled = true;
  for (let i = 1; i <= 8; i++) profiler.record(sample(i));
  const frames = capture.finish();
  profiler.record(sample(9));
  expect(frames.map((f) => f.start)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(profiler.frames().map((f) => f.start)).toEqual([8, 9]);
  expect(profiler.enabled).toBe(true);
});
test("overflow and nonmonotonic samples invalidate the capture without throwing in the renderer", () => {
  for (const starts of [
    [1, 2, 3],
    [1, 1],
    [2, 1],
  ]) {
    const profiler = new SkiaFrameProfiler();
    profiler.enabled = true;
    const capture = collectFrames(profiler, 2);
    for (const start of starts)
      expect(() => {
        profiler.record(sample(start));
      }).not.toThrow();
    expect(() => capture.finish()).toThrow();
  }
});
test("heartbeat and interaction claims exclude one another in both orders", () => {
  for (const [a, b] of [
    ["heartbeat", "interaction"],
    ["interaction", "heartbeat"],
  ]) {
    const release = claimBrowserCapture(a);
    try {
      expect(() => claimBrowserCapture(b)).toThrow("already active");
    } finally {
      release();
    }
    const next = claimBrowserCapture(b);
    release(); // An old release must not clear a later capture.
    try {
      expect(() => claimBrowserCapture(a)).toThrow("already active");
    } finally {
      next();
    }
  }
});
