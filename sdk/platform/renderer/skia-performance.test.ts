import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, spyOn, test } from "bun:test";
import {
  SkiaFrameProfiler,
  skiaFrameProfiler,
  profileSkiaFrame,
  noteSkiaDamage,
  noteSkiaPhase,
  noteSkiaPicture,
  profileSkiaPhase,
  currentSkiaFrameStart,
  noteSkiaGpuTime,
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
test("subscribers own their samples and a failed consumer cannot break presentation", () => {
  const profiler = new SkiaFrameProfiler(2);
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const seen: number[] = [];
  profiler.enabled = true;
  profiler.subscribe((frame) => {
    requireFixture(
      frame.phases.compose,
      "skia-performance.test.ts:29: expected frame.phases.compose",
    ).duration = 99;
  });
  profiler.subscribe(() => {
    throw new Error("consumer failed");
  });
  const stop = profiler.subscribe((frame) => {
    seen.push(
      requireFixture(
        frame.phases.compose,
        "skia-performance.test.ts:35: expected frame.phases.compose",
      ).duration,
    );
  });
  try {
    profiler.record(sample(1));
    profiler.record(sample(2));
    stop();
    profiler.record(sample(3));
    expect(seen).toEqual([1, 1]);
    expect(
      requireFixture(
        profiler.frames()[0].phases.compose,
        "skia-performance.test.ts:43: expected profiler.frames()[0].phases.compose",
      ).duration,
    ).toBe(1);
    expect(errors).toHaveBeenCalledTimes(1);
  } finally {
    errors.mockRestore();
  }
});
test("bounded frame capture retains chronological samples and returns owned snapshots", () => {
  const profiler = new SkiaFrameProfiler(2);
  profiler.record(sample(0));
  expect(profiler.frames()).toEqual([]);
  profiler.enabled = true;
  for (let i = 1; i <= 5; i++) profiler.record(sample(i));
  const frames = profiler.frames();
  expect(frames.map((frame) => frame.start)).toEqual([4, 5]);
  requireFixture(
    frames[0].phases.compose,
    "skia-performance.test.ts:57: expected frames[0].phases.compose",
  ).duration = 99;
  expect(
    requireFixture(
      profiler.frames()[0].phases.compose,
      "skia-performance.test.ts:58: expected profiler.frames()[0].phases.compose",
    ).duration,
  ).toBe(1);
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
    expect(frames[0].pictures).toEqual({ recorded: 1 });
    expect(frames[1].pictures).toEqual({ reused: 1 });
    expect(frames[0].pictureRoots[2]).toEqual({ kind: "displayList", outcomes: { recorded: 1 } });
    expect(frames[1].phases.compose).toEqual({ start: 1, duration: 2 });
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
  }
});
test("disabled capture never reads a clock or swallows errors", () => {
  // Capture the exact diagnostic hook for receiver-preserving forwarding or restoration after the probe.
  // oxlint-disable-next-line typescript/unbound-method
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

test("desktop capture includes host work and folds renderer samples into one frame", () => {
  skiaFrameProfiler.reset();
  skiaFrameProfiler.enabled = true;
  try {
    profileSkiaFrame(
      3,
      () => {
        profileSkiaPhase("acquire", () => {});
        profileSkiaFrame(3, () => {
          noteSkiaPicture(1, "window", "reused");
          profileSkiaPhase("compose", () => {});
          return true;
        });
        profileSkiaPhase("present", () => {
          profileSkiaPhase("cursor", () => {});
        });
        return true;
      },
      "desktop",
      4,
    );
    const frames = skiaFrameProfiler.frames();
    expect(frames).toHaveLength(1);
    const frame = frames[0];
    expect(frame.scope).toBe("desktop");
    expect(frame.scheduleDelay).toBe(4);
    expect(frame.pictures).toEqual({ reused: 1 });
    for (const phase of Object.values(frame.phases)) {
      expect(phase.start).toBeGreaterThanOrEqual(frame.start);
      expect(phase.start + phase.duration).toBeLessThanOrEqual(frame.start + frame.duration);
    }
    expect(
      requireFixture(
        frame.phases.present,
        "skia-performance.test.ts:141: expected frame.phases.present",
      ).duration,
    ).toBeGreaterThanOrEqual(
      requireFixture(
        frame.phases.cursor,
        "skia-performance.test.ts:141: expected frame.phases.cursor",
      ).duration,
    );
    expect(() =>
      profileSkiaFrame(
        1,
        () =>
          profileSkiaPhase("present", () => {
            throw new Error("host present failed");
          }),
        "desktop",
      ),
    ).toThrow("host present failed");
    expect(
      requireFixture(
        skiaFrameProfiler.frames().at(-1),
        "skia-performance.test.ts:152: expected skiaFrameProfiler.frames().at(-1)",
      ).outcome,
    ).toBe("error");
    expect(
      requireFixture(
        skiaFrameProfiler.frames().at(-1),
        "skia-performance.test.ts:153: expected skiaFrameProfiler.frames().at(-1)",
      ).phases.present,
    ).toBeDefined();
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
  }
});

test("a recorded frame carries the noted damage and interval, and copySample copies them", () => {
  skiaFrameProfiler.reset();
  skiaFrameProfiler.enabled = true;
  try {
    // Outside a frame the note is a no-op, like noteSkiaPhase.
    noteSkiaDamage(9, 1, 0);
    profileSkiaFrame(
      1,
      () => {
        noteSkiaDamage(2, 0.25, 1);
        return true;
      },
      "desktop",
      3,
      16.5,
    );
    profileSkiaFrame(1, () => true, "desktop");
    const seen: unknown[] = [];
    const stop = skiaFrameProfiler.subscribe((frame) => seen.push(frame.damage));
    profileSkiaFrame(1, () => {
      noteSkiaDamage(1, 1, 0);
      return true;
    });
    stop();
    const frames = skiaFrameProfiler.frames();
    expect(frames[0].damage).toEqual({ rects: 2, fraction: 0.25, bufferAge: 1 });
    expect(frames[0].interval).toBe(16.5);
    expect(frames[1].damage).toBeUndefined();
    expect(frames[1].interval).toBeUndefined();
    expect(seen).toEqual([{ rects: 1, fraction: 1, bufferAge: 0 }]);
    // Frames hand out copies: mutating one cannot change the retained ring.
    (frames[0].damage as { rects: number }).rects = 99;
    expect(
      requireFixture(
        skiaFrameProfiler.frames()[0].damage,
        "skia-performance.test.ts:192: expected skiaFrameProfiler.frames()[0].damage",
      ).rects,
    ).toBe(2);
    expect(skiaFrameProfiler.trace().traceEvents[0]).toMatchObject({
      args: { interval: 16.5, damage: { rects: 2, fraction: 0.25, bufferAge: 1 } },
    });
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
  }
});

test("a GPU time that arrives frames later lands on the frame that began it", () => {
  const enabled = skiaFrameProfiler.enabled;
  skiaFrameProfiler.reset();
  skiaFrameProfiler.enabled = true;
  try {
    expect(currentSkiaFrameStart()).toBeUndefined();
    const starts: number[] = [];
    for (let i = 0; i < 2; i++)
      profileSkiaFrame(
        1,
        () => {
          starts.push(
            requireFixture(
              currentSkiaFrameStart(),
              "skia-performance.test.ts:213: expected currentSkiaFrameStart()",
            ),
          );
          // A renderer frame nested in the desktop frame keys by the desktop's.
          profileSkiaFrame(1, () => {
            expect(currentSkiaFrameStart()).toBe(starts[i]);
            return true;
          });
          return true;
        },
        "desktop",
      );
    expect(currentSkiaFrameStart()).toBeUndefined();
    const frames = skiaFrameProfiler.frames();
    expect(frames.map((f) => f.start)).toEqual(starts);
    expect(frames[0].gpuMs).toBeUndefined();
    noteSkiaGpuTime(starts[0], 3.5, 7);
    noteSkiaGpuTime(starts[1], 1.25);
    noteSkiaGpuTime(-1, 9); // its frame left the ring: kept in the GPU list only
    const after = skiaFrameProfiler.frames();
    expect(after[0]).toMatchObject({ gpuMs: 3.5, gpuSpanMs: 7 });
    expect(after[1].gpuMs).toBe(1.25);
    expect(after[1].gpuSpanMs).toBeUndefined();
    expect(skiaFrameProfiler.gpuTimes()).toEqual([
      { start: starts[0], gpuMs: 3.5, gpuSpanMs: 7 },
      { start: starts[1], gpuMs: 1.25 },
      { start: -1, gpuMs: 9 },
    ]);
    expect(skiaFrameProfiler.trace().traceEvents[0].args).toMatchObject({ gpuMs: 3.5 });
    skiaFrameProfiler.reset();
    expect(skiaFrameProfiler.gpuTimes()).toEqual([]);
  } finally {
    skiaFrameProfiler.reset();
    skiaFrameProfiler.enabled = enabled;
  }
});
