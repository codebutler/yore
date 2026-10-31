import { expect, test } from "bun:test";
import { scrollStep, summarize } from "./performance-stats.ts";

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
