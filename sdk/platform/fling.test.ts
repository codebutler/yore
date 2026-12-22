import { describe, expect, test } from "bun:test";
import {
  createVelocityTracker,
  FLING_DECELERATION,
  FLING_MAX_STEP_MS,
  FLING_MAX_VELOCITY,
  FLING_STALL_MS,
  flingStep,
  flings,
} from "./fling.ts";

describe("velocity tracker", () => {
  test("measures a steady finger's speed", () => {
    const tracker = createVelocityTracker();
    for (let t = 0; t <= 80; t += 8) tracker.add(t, 0, 100 - t);
    const velocity = tracker.velocity(80);
    expect(velocity.x).toBeCloseTo(0);
    expect(velocity.y).toBeCloseTo(-1);
  });

  test("measures over the window, not the last two samples of a batch", () => {
    const tracker = createVelocityTracker();
    tracker.add(0, 0, 0);
    tracker.add(16, 0, 32);
    // A turn's batch: two samples, a hair apart.
    tracker.add(32, 0, 60);
    tracker.add(32.1, 0, 64);
    expect(tracker.velocity(33).y).toBeCloseTo(64 / 32.1);
  });

  test("a finger that stopped before lifting has no speed", () => {
    const tracker = createVelocityTracker();
    for (let t = 0; t <= 80; t += 8) tracker.add(t, 0, t * 2);
    expect(tracker.velocity(80 + FLING_STALL_MS + 1)).toEqual({ x: 0, y: 0 });
  });

  test("forgets samples older than the window", () => {
    const tracker = createVelocityTracker();
    // Slow for a long time, then fast at the end.
    for (let t = 0; t < 1000; t += 10) tracker.add(t, 0, t * 0.1);
    for (let t = 1000; t <= 1100; t += 10) tracker.add(t, 0, 100 + (t - 1000) * 2);
    expect(tracker.velocity(1100).y).toBeCloseTo(2);
  });

  test("a finger that sat still and then flicked is measured on the flick", () => {
    const tracker = createVelocityTracker();
    tracker.add(0, 0, 0);
    for (let t = 400; t <= 480; t += 8) tracker.add(t, 0, (t - 400) * 2);
    expect(tracker.velocity(480).y).toBeCloseTo(2);
  });

  test("a shift is no motion", () => {
    const tracker = createVelocityTracker();
    for (let t = 0; t <= 40; t += 8) tracker.add(t, 0, t);
    tracker.shift(0, 50);
    for (let t = 48; t <= 80; t += 8) tracker.add(t, 0, t + 50);
    expect(tracker.velocity(80).y).toBeCloseTo(1);
  });

  test("one sample, or none, says nothing", () => {
    const tracker = createVelocityTracker();
    expect(tracker.velocity(0)).toEqual({ x: 0, y: 0 });
    tracker.add(0, 5, 5);
    expect(tracker.velocity(0)).toEqual({ x: 0, y: 0 });
  });

  test("caps an implausible speed", () => {
    const tracker = createVelocityTracker();
    tracker.add(0, 0, 0);
    tracker.add(10, 0, 10_000);
    expect(Math.hypot(tracker.velocity(10).x, tracker.velocity(10).y)).toBeCloseTo(
      FLING_MAX_VELOCITY,
    );
  });
});

describe("fling", () => {
  test("a slow release does not fling", () => {
    expect(flings({ x: 0, y: 0.1 })).toBe(false);
    expect(flings({ x: 0.5, y: 0 })).toBe(true);
  });

  test("decelerates the same whatever the frame rate", () => {
    const start = { x: 0, y: 2 };
    const whole = flingStep(start, 32);
    const first = flingStep(start, 16);
    const second = flingStep(first.velocity, 16);
    expect(first.dy + second.dy).toBeCloseTo(whole.dy, 9);
    expect(second.velocity.y).toBeCloseTo(whole.velocity.y, 9);
    expect(whole.velocity.y).toBeCloseTo(2 * FLING_DECELERATION ** 32, 9);
  });

  test("a late frame counts as one long frame, not the time it was late", () => {
    const start = { x: 0, y: 2 };
    const late = flingStep(start, 900);
    const capped = flingStep(start, FLING_MAX_STEP_MS);
    expect(late.dy).toBeCloseTo(capped.dy, 9);
    expect(late.velocity.y).toBeCloseTo(capped.velocity.y, 9);
    expect(late.done).toBe(false);
  });

  test("covers about v/−ln r in total, then stops", () => {
    let velocity = { x: 0, y: 2 };
    let travelled = 0;
    let frames = 0;
    for (;;) {
      const step = flingStep(velocity, 16);
      travelled += step.dy;
      velocity = step.velocity;
      frames++;
      if (step.done) break;
      if (frames > 10_000) throw new Error("never stopped");
    }
    const limit = 2 / -Math.log(FLING_DECELERATION);
    expect(travelled).toBeLessThan(limit);
    expect(travelled).toBeGreaterThan(limit * 0.98);
    // About 3 s at 60 Hz for a 2000 pt/s flick.
    expect(frames).toBeGreaterThan(120);
    expect(frames).toBeLessThan(250);
  });
});
