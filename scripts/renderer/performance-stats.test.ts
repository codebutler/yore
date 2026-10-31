import { expect, test } from "bun:test";
import { frameCadence, scrollStep, summarize } from "./performance-stats.ts";

test("percentiles use nearest rank and reject invalid measurements", () => {
  expect(summarize([4, 1, 3, 2])).toEqual({
    count: 4,
    min: 1,
    median: 2,
    p95: 4,
    p99: 4,
    max: 4,
    mean: 2.5,
  });
  for (const values of [[], [NaN], [Infinity], [-1]]) expect(() => summarize(values)).toThrow();
});

test("long scroll workloads never measure clamped no-ops", () => {
  let previous = 0;
  for (let frame = 1; frame < 10000; frame++) {
    const next = scrollStep(frame);
    expect(Math.abs(next - previous)).toBe(22);
    expect(next).toBeGreaterThanOrEqual(0);
    expect(next).toBeLessThanOrEqual(880);
    previous = next;
  }
});

test("cadence counts missed callbacks against the requested display rate", () => {
  const at60 = frameCadence([0, 16.67, 33.34, 66.68], 60);
  expect(at60.lateIntervals).toBe(1);
  expect(at60.estimatedMissedCallbacks).toBe(1);
  expect(frameCadence([0, 8.33, 16.66, 33.32], 120).estimatedMissedCallbacks).toBe(1);
  // An idle interval between separately requested draws must never be fed in here.
  expect(frameCadence([0, 1000], 60).estimatedMissedCallbacks).toBe(59);
  for (const values of [[], [0], [0, 0], [2, 1], [0, NaN]])
    expect(() => frameCadence(values, 60)).toThrow();
  expect(() => frameCadence([0, 1], 0)).toThrow();
});
