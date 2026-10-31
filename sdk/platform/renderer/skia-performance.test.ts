import { expect, test } from "bun:test";
import {
  SkiaFrameProfiler,
  skiaFrameProfiler,
  profileSkiaFrame,
  noteSkiaPhase,
  noteSkiaPicture,
} from "./skia-performance.ts";

const sample = (start: number) => ({
  start,
  duration: 2,
  roots: 1,
  outcome: "presented" as const,
  phases: { compose: { start, duration: 1 } },
  pictures: { reused: 1 },
  pictureRoots: { 1: { kind: "window" as const, outcomes: { reused: 1 } } },
});
test("bounded frame capture retains chronological samples and returns owned snapshots", () => {
  const profiler = new SkiaFrameProfiler(2);
  profiler.record(sample(0));
  expect(profiler.frames()).toEqual([]);
  profiler.enabled = true;
  for (let i = 1; i <= 5; i++) profiler.record(sample(i));
  const frames = profiler.frames();
  expect(frames.map((frame) => frame.start)).toEqual([4, 5]);
  frames[0]!.phases.compose!.duration = 99;
  expect(profiler.frames()[0]!.phases.compose!.duration).toBe(1);
  expect(profiler.trace().traceEvents[0]).toMatchObject({ ts: 4000, dur: 2000, ph: "X" });
  profiler.reset();
  expect(profiler.frames()).toEqual([]);
  expect(() => new SkiaFrameProfiler(0)).toThrow();
});
test("capture distinguishes skipped/error frames and isolates nested frame accounting", () => {
  skiaFrameProfiler.reset();
  skiaFrameProfiler.enabled = true;
  try {
    expect(
      profileSkiaFrame(2, () => {
        noteSkiaPicture(1, "window", "reused");
        profileSkiaFrame(1, () => {
          noteSkiaPicture(2, "displayList", "recorded");
          return false;
        });
        noteSkiaPhase("compose", 1, 2);
        return true;
      }),
    ).toBe(true);
    expect(() =>
      profileSkiaFrame(3, () => {
        throw new Error("paint failed");
      }),
    ).toThrow("paint failed");
    const frames = skiaFrameProfiler.frames();
    expect(frames.map((frame) => frame.outcome)).toEqual(["skipped", "presented", "error"]);
    expect(frames[0]!.pictures).toEqual({ recorded: 1 });
    expect(frames[1]!.pictures).toEqual({ reused: 1 });
    expect(frames[0]!.pictureRoots[2]).toEqual({ kind: "displayList", outcomes: { recorded: 1 } });
    expect(frames[1]!.phases.compose).toEqual({ start: 1, duration: 2 });
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
  }
});
test("disabled capture never reads a clock or swallows errors", () => {
  const now = performance.now;
  performance.now = () => {
    throw new Error("unexpected clock read");
  };
  try {
    expect(profileSkiaFrame(1, () => true)).toBe(true);
    expect(() =>
      profileSkiaFrame(1, () => {
        throw new Error("original");
      }),
    ).toThrow("original");
  } finally {
    performance.now = now;
  }
});
