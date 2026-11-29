import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { createPerfRecorder } from "./perf.ts";

const clock = (times: number[]) => {
  let i = 0;
  return () =>
    requiredFixtureValue(
      times[Math.min(i++, times.length - 1)],
      "expected times[Math.min(i++, times.length - 1)]",
    );
};

describe("perf recorder", () => {
  test("phases sum to the draw's main-thread time", () => {
    const rec = createPerfRecorder(clock([0, 2, 5, 9, 10]));
    const span = rec.begin("pan");
    span.mark("tiles");
    span.mark("project");
    span.mark("steps");
    span.mark("post");
    span.end({ vertices: 3, bytes: 48 });
    const r = requiredFixtureValue(rec.records()[0], "expected rec.records()[0]");
    expect(r).toMatchObject({ tiles: 2, project: 3, steps: 4, post: 1, mainMs: 10 });
    expect(r.vertices).toBe(3);
    expect(r.bytes).toBe(48);
  });

  test("p95 over 100 draws", () => {
    let t = 0;
    const rec = createPerfRecorder(() => t);
    for (let ms = 1; ms <= 100; ms++) {
      const span = rec.begin("zoom");
      t += ms;
      span.mark("steps");
      span.end({ vertices: 0, bytes: 0 });
    }
    const s = rec.summary();
    expect(s.p95).toBe(95);
    expect(s.p50).toBe(50);
    expect(s.max).toBe(100);
    expect(s.longestMain).toBe(100);
  });

  test("ring buffer keeps the newest 500", () => {
    let t = 0;
    const rec = createPerfRecorder(() => t++);
    for (let i = 0; i < 600; i++) rec.begin("tile").end({ vertices: i, bytes: 0 });
    expect(rec.records().length).toBe(500);
    expect(requiredFixtureValue(rec.records()[0], "expected rec.records()[0]").vertices).toBe(100);
    expect(requiredFixtureValue(rec.records()[499], "expected rec.records()[499]").vertices).toBe(
      599,
    );
  });

  test("byTrigger counts and paint p95", () => {
    const rec = createPerfRecorder(() => 0);
    for (const t of ["pan", "pan", "tile"] as const) rec.begin(t).end({ vertices: 0, bytes: 0 });
    for (let i = 1; i <= 20; i++) rec.paint(i);
    const s = rec.summary();
    expect(s.byTrigger).toEqual({ pan: 2, tile: 1 });
    expect(s.paintP95).toBe(19);
  });
});
