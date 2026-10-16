import { describe, expect, test } from "bun:test";
import {
  FLICKER_CAP,
  FLICKER_LAST_START_MS,
  FLICKER_MS,
  FLICKER_STEP_MS,
  flickerOpacity,
  flickerSchedule,
  flickerSweepMs,
} from "./flicker-schedule.ts";

describe("flickerOpacity", () => {
  test("held at 0 before its delay, then the stepped 0 → 1 → 0.2 → 1, then 1", () => {
    const d = 100;
    expect(flickerOpacity(d, true, 0, FLICKER_MS)).toBe(0);
    expect(flickerOpacity(d, true, d + 0.1 * FLICKER_MS, FLICKER_MS)).toBe(0);
    expect(flickerOpacity(d, true, d + 0.3 * FLICKER_MS, FLICKER_MS)).toBe(1);
    expect(flickerOpacity(d, true, d + 0.6 * FLICKER_MS, FLICKER_MS)).toBe(0.2);
    expect(flickerOpacity(d, true, d + 0.8 * FLICKER_MS, FLICKER_MS)).toBe(1);
    expect(flickerOpacity(d, true, d + 5 * FLICKER_MS, FLICKER_MS)).toBe(1);
  });

  test("past the cap a control just appears at its delay", () => {
    expect(flickerOpacity(50, false, 49)).toBe(0);
    expect(flickerOpacity(50, false, 50)).toBe(1);
  });
});

function grid(n: number, cols = 4) {
  return Array.from({ length: n }, (_, i) => ({
    left: (i % cols) * 40,
    top: Math.floor(i / cols) * 30,
  }));
}

describe("flickerSchedule", () => {
  test("empty input schedules nothing", () => {
    expect(flickerSchedule([])).toEqual([]);
    expect(flickerSweepMs([])).toBe(0);
  });

  test("reading order: top first, then left", () => {
    const rects = [
      { left: 100, top: 50 },
      { left: 0, top: 50 },
      { left: 200, top: 0 },
      { left: 10, top: 0 },
    ];
    expect(flickerSchedule(rects).map((slot) => slot.index)).toEqual([3, 2, 1, 0]);
  });

  test("ties keep input order", () => {
    const rects = [
      { left: 0, top: 0 },
      { left: 0, top: 0 },
    ];
    expect(flickerSchedule(rects).map((slot) => slot.index)).toEqual([0, 1]);
  });

  test("small panels step 22 ms apart", () => {
    const slots = flickerSchedule(grid(10));
    expect(slots.map((slot) => slot.delay)).toEqual(
      Array.from({ length: 10 }, (_, i) => i * FLICKER_STEP_MS),
    );
    expect(slots.every((slot) => slot.animate)).toBe(true);
    expect(flickerSweepMs(slots)).toBe(9 * FLICKER_STEP_MS + FLICKER_MS);
  });

  test("25 controls are not compressed", () => {
    const slots = flickerSchedule(grid(25));
    expect(slots.at(-1)?.delay).toBe(24 * FLICKER_STEP_MS);
  });

  test("past 25 the step compresses so the last starts by 420 ms", () => {
    const slots = flickerSchedule(grid(40));
    const last = slots.at(-1)?.delay ?? 0;
    expect(last).toBeCloseTo(FLICKER_LAST_START_MS);
    expect(slots[1]?.delay).toBeCloseTo(FLICKER_LAST_START_MS / 39);
    expect(flickerSweepMs(slots)).toBeLessThanOrEqual(600);
  });

  test("caps animation at 48; overflow appears with the last group", () => {
    const slots = flickerSchedule(grid(70));
    expect(slots).toHaveLength(70);
    const animated = slots.filter((slot) => slot.animate);
    expect(animated).toHaveLength(FLICKER_CAP);
    const lastAnimated = animated.at(-1)?.delay ?? 0;
    expect(lastAnimated).toBeCloseTo(FLICKER_LAST_START_MS);
    for (const slot of slots.slice(FLICKER_CAP)) {
      expect(slot.animate).toBe(false);
      expect(slot.delay).toBe(lastAnimated);
    }
    // Every input index appears exactly once — nothing is left hidden.
    expect(new Set(slots.map((slot) => slot.index)).size).toBe(70);
  });
});
