import { expect, test } from "bun:test";
import { frameCadence, scrollStep, summarize, validateWheelTravel } from "./performance-stats.ts";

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

test("wheel travel rejects clamped or unrelated scrolling but permits coalesced movement", () => {
  const sample = (at: number, before: number, after: number, id = 2) => ({
    at,
    root: 1,
    id,
    before,
    after,
  });
  const full = [sample(10, 0, 1200), sample(50, 1200, 0)];
  expect(validateWheelTravel(full, 0, 50, 100, 1200).valid).toBe(true);
  // Both phases moved, but the end-stop discarded part of the input.
  const clamped = [sample(10, 0, 1878), sample(50, 1878, 0)];
  expect(validateWheelTravel(clamped, 0, 50, 100, 2400).valid).toBe(false);
  expect(validateWheelTravel(clamped, 0, 50, 100, null).valid).toBe(true);
  expect(validateWheelTravel([full[0]!, sample(50, 1200, 0, 3)], 0, 50, 100, 1200).valid).toBe(
    false,
  );
  expect(
    validateWheelTravel([sample(-1, 0, 1200), sample(100, 1200, 0)], 0, 50, 100, 1200).valid,
  ).toBe(false);
  expect(validateWheelTravel([], 0, 50, 100, 1200).valid).toBe(false);
  expect(() => validateWheelTravel(full, 0, 0, 100, 1200)).toThrow("phases");
  expect(() => validateWheelTravel(full, 0, 50, 100, 0)).toThrow("positive");
  expect(() => validateWheelTravel([sample(10, 0, NaN)], 0, 50, 100, 1200)).toThrow("observation");
});
