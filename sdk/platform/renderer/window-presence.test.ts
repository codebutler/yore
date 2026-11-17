import { afterEach, expect, test } from "bun:test";
import { setAnimationDurationProvider } from "./animation-duration.ts";
import {
  WINDOW_PRESENCE,
  cubicBezier,
  presenceDuration,
  presenceEase,
  presenceSample,
  presenceTarget,
} from "./window-presence.ts";

afterEach(() => {
  setAnimationDurationProvider((ms) => ms);
});

test("a hidden window is clear and tipped back; a shown one is opaque and flat", () => {
  expect(presenceTarget({ visible: false, active: true, dialog: false })).toEqual({
    alpha: 0,
    tilt: 1,
  });
  expect(presenceTarget({ visible: true, active: true, dialog: false })).toEqual({
    alpha: 1,
    tilt: 0,
  });
  // Before the frame has an active state it reads as active.
  expect(presenceTarget({ visible: true, active: undefined, dialog: false }).alpha).toBe(1);
});

test("an inactive ordinary window dims; a dialog never does", () => {
  expect(presenceTarget({ visible: true, active: false, dialog: false }).alpha).toBe(
    WINDOW_PRESENCE.inactiveAlpha,
  );
  expect(presenceTarget({ visible: true, active: false, dialog: true }).alpha).toBe(1);
});

test("the duration belongs to the state being entered, scaled by the speed preference", () => {
  expect(presenceDuration({ alpha: 1, tilt: 0 })).toBe(WINDOW_PRESENCE.arriveMs);
  expect(presenceDuration({ alpha: WINDOW_PRESENCE.inactiveAlpha, tilt: 0 })).toBe(
    WINDOW_PRESENCE.arriveMs,
  );
  expect(presenceDuration({ alpha: 0, tilt: 1 })).toBe(WINDOW_PRESENCE.leaveMs);
  setAnimationDurationProvider((ms) => ms * 2);
  expect(presenceDuration({ alpha: 1, tilt: 0 })).toBe(WINDOW_PRESENCE.arriveMs * 2);
});

test("the curve is CSS ease", () => {
  // cubic-bezier(0.25, 0.1, 0.25, 1), solved independently by bisection.
  expect(presenceEase(0)).toBe(0);
  expect(presenceEase(1)).toBe(1);
  expect(presenceEase(0.25)).toBeCloseTo(0.4085, 3);
  expect(presenceEase(0.5)).toBeCloseTo(0.8024, 3);
  expect(presenceEase(0.75)).toBeCloseTo(0.9604, 3);
  const linear = cubicBezier(0, 0, 1, 1);
  for (const x of [0.1, 0.3, 0.7, 0.9]) expect(linear(x)).toBeCloseTo(x, 4);
});

test("a sample runs from one presence to the next along the curve", () => {
  const from = { alpha: 0, tilt: 1 };
  const to = { alpha: 1, tilt: 0 };
  expect(presenceSample(from, to, 0, 500)).toEqual(from);
  expect(presenceSample(from, to, 500, 500)).toEqual(to);
  expect(presenceSample(from, to, 900, 500)).toEqual(to);
  expect(presenceSample(from, to, 100, 0)).toEqual(to);
  const mid = presenceSample(from, to, 250, 500);
  expect(mid.alpha).toBeCloseTo(0.8024, 3);
  expect(mid.tilt).toBeCloseTo(1 - 0.8024, 3);
});
