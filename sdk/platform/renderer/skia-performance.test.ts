import { expect, spyOn, test } from "bun:test";
import {
  SkiaFrameProfiler,
  skiaFrameProfiler,
  profileSkiaFrame,
  noteSkiaDamage,
  noteSkiaPhase,
  noteSkiaPicture,
  profileSkiaPhase,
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
    frame.phases.compose!.duration = 99;
  });
  profiler.subscribe(() => {
    throw new Error("consumer failed");
  });
  const stop = profiler.subscribe((frame) => {
    seen.push(frame.phases.compose!.duration);
  });
  try {
    profiler.record(sample(1));
    profiler.record(sample(2));
    stop();
    profiler.record(sample(3));
    expect(seen).toEqual([1, 1]);
    expect(profiler.frames()[0]!.phases.compose!.duration).toBe(1);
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
        profileSkiaPhase("present", () => profileSkiaPhase("cursor", () => {}));
        return true;
      },
      "desktop",
      4,
    );
    const frames = skiaFrameProfiler.frames();
    expect(frames).toHaveLength(1);
    const frame = frames[0]!;
    expect(frame.scope).toBe("desktop");
    expect(frame.scheduleDelay).toBe(4);
    expect(frame.pictures).toEqual({ reused: 1 });
    for (const phase of Object.values(frame.phases)) {
      expect(phase!.start).toBeGreaterThanOrEqual(frame.start);
      expect(phase!.start + phase!.duration).toBeLessThanOrEqual(frame.start + frame.duration);
    }
    expect(frame.phases.present!.duration).toBeGreaterThanOrEqual(frame.phases.cursor!.duration);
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
    expect(skiaFrameProfiler.frames().at(-1)!.outcome).toBe("error");
    expect(skiaFrameProfiler.frames().at(-1)!.phases.present).toBeDefined();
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
    expect(frames[0]!.damage).toEqual({ rects: 2, fraction: 0.25, bufferAge: 1 });
    expect(frames[0]!.interval).toBe(16.5);
    expect(frames[1]!.damage).toBeUndefined();
    expect(frames[1]!.interval).toBeUndefined();
    expect(seen).toEqual([{ rects: 1, fraction: 1, bufferAge: 0 }]);
    // Frames hand out copies: mutating one cannot change the retained ring.
    (frames[0]!.damage as { rects: number }).rects = 99;
    expect(skiaFrameProfiler.frames()[0]!.damage!.rects).toBe(2);
    expect(skiaFrameProfiler.trace().traceEvents[0]).toMatchObject({
      args: { interval: 16.5, damage: { rects: 2, fraction: 0.25, bufferAge: 1 } },
    });
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
  }
});
