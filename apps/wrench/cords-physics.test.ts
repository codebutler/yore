// Cord physics (F16 § 8.3): a pinned rope settles and sleeps, an end that
// moves wakes it, a bounce and a pulse wake it, a recoil springs home.

import { describe, expect, test } from "bun:test";
import { catenary, polylineLength } from "./cords-geometry.ts";
import {
  bounceRope,
  createRope,
  MAX_STEPS,
  pinRope,
  pointAlong,
  pulseRope,
  RECOIL_S,
  recoilPoint,
  ropeLength,
  ropePoints,
  SLEEP_FRAMES,
  STEP,
  stepRope,
  wake,
} from "./cords-physics.ts";

const FRAME = 1 / 60;
const from = { x: 40, y: 60 };
const to = { x: 300, y: 120 };

function distanceToPolyline(
  p: { x: number; y: number },
  line: readonly { x: number; y: number }[],
) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    best = Math.min(best, Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t)));
  }
  return best;
}

function run(rope: ReturnType<typeof createRope>, frames: number): number {
  let awake = 0;
  for (let i = 0; i < frames; i++) if (stepRope(rope, FRAME)) awake++;
  return awake;
}

describe("stepRope", () => {
  test("newly shown cords stay at rest until an interaction wakes them", () => {
    for (const end of [to, { x: 40, y: 400 }, { x: 500, y: 60 }]) {
      const rope = createRope(from, end);
      const initial = ropePoints(rope);
      expect(rope.asleep).toBe(true);
      expect(run(rope, 120)).toBe(0);
      expect(ropePoints(rope)).toEqual(initial);
      pinRope(rope, from, { x: end.x + 20, y: end.y });
      expect(run(rope, 10)).toBeGreaterThan(0);
    }
  });

  test("a rope seeded from its catenary settles near it, keeps its segment lengths and sleeps", () => {
    const rope = createRope(from, to);
    const seeded = ropePoints(rope);
    wake(rope);
    run(rope, 240);
    expect(rope.asleep).toBe(true);
    const points = ropePoints(rope);
    expect(points[0]).toEqual(from);
    expect(points[rope.n]).toEqual(to);
    for (let i = 1; i <= rope.n; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      expect(Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - rope.rest)).toBeLessThan(0.5);
    }
    // The physics agrees with the closed form to within a few pixels (the
    // rope's points sit at equal arc lengths, the catenary's at equal x).
    for (const p of points) expect(distanceToPolyline(p, seeded)).toBeLessThan(4);
    expect(Math.abs(polylineLength(points) - polylineLength(catenary(from, to)))).toBeLessThan(4);
  });

  test("asleep, it is not stepped; a frame past the clamp steps at most MAX_STEPS", () => {
    const rope = createRope(from, to);
    run(rope, 240);
    const x = Array.from(rope.x);
    expect(stepRope(rope, FRAME)).toBe(false);
    expect(Array.from(rope.x)).toEqual(x);
    wake(rope);
    stepRope(rope, 1);
    expect(rope.accumulator).toBeLessThan(STEP);
    expect(rope.accumulator).toBeGreaterThanOrEqual(0);
    expect(MAX_STEPS * STEP).toBeLessThan(0.05);
  });

  test("it sleeps after SLEEP_FRAMES still frames, not before", () => {
    const rope = createRope(from, to);
    wake(rope);
    let frames = 0;
    while (!rope.asleep && frames < 1000) {
      stepRope(rope, FRAME);
      frames++;
    }
    expect(rope.asleep).toBe(true);
    expect(frames).toBeGreaterThanOrEqual(SLEEP_FRAMES);
    expect(frames).toBeLessThan(400);
  });
});

describe("pinRope", () => {
  test("an end that moves more than half a pixel wakes the rope and refits its rest length", () => {
    const rope = createRope(from, to);
    run(rope, 240);
    expect(pinRope(rope, from, { x: to.x + 0.3, y: to.y })).toBe(false);
    expect(rope.asleep).toBe(true);
    const rest = rope.rest;
    expect(pinRope(rope, from, { x: to.x + 80, y: to.y })).toBe(true);
    expect(rope.asleep).toBe(false);
    expect(rope.rest).toBeGreaterThan(rest);
    // It swings, then settles with the new end pinned.
    expect(run(rope, 10)).toBeGreaterThan(0);
    run(rope, 400);
    expect(rope.asleep).toBe(true);
    expect(ropePoints(rope)[rope.n]).toEqual({ x: to.x + 80, y: to.y });
  });
});

describe("bounce and pulse", () => {
  test("a bounce wakes a settled rope and moves its middle", () => {
    const rope = createRope(from, to);
    run(rope, 240);
    const mid = rope.y[Math.floor(rope.n / 2)]!;
    bounceRope(rope);
    expect(rope.asleep).toBe(false);
    stepRope(rope, FRAME);
    expect(rope.y[Math.floor(rope.n / 2)]).not.toBeCloseTo(mid, 1);
    run(rope, 400);
    expect(rope.asleep).toBe(true);
  });

  test("pulses coalesce within 100 ms, keep the rope awake, and are spent past the end", () => {
    const rope = createRope(from, to);
    run(rope, 240);
    expect(pulseRope(rope, 1.0)).toBe(true);
    expect(pulseRope(rope, 1.05)).toBe(false);
    expect(pulseRope(rope, 1.2)).toBe(true);
    expect(rope.pulses).toEqual([0, 0]);
    expect(rope.asleep).toBe(false);
    stepRope(rope, FRAME);
    expect(rope.pulses[0]).toBeCloseTo(600 * FRAME, 5);
    // A pulse travels the whole rope (plus its own length) before it is spent.
    const length = ropeLength(rope);
    let frames = 0;
    while (rope.pulses.length && frames < 1000) {
      stepRope(rope, FRAME);
      frames++;
    }
    expect(frames * 600 * FRAME).toBeGreaterThanOrEqual(length);
    run(rope, 240);
    expect(rope.asleep).toBe(true);
  });
});

describe("pointAlong and recoilPoint", () => {
  test("pointAlong walks the polyline and clamps", () => {
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ];
    expect(pointAlong(points, -1)).toEqual({ x: 0, y: 0 });
    expect(pointAlong(points, 5)).toEqual({ x: 5, y: 0 });
    expect(pointAlong(points, 15)).toEqual({ x: 10, y: 5 });
    expect(pointAlong(points, 50)).toEqual({ x: 10, y: 10 });
  });

  test("a recoil starts where it was let go and is home by RECOIL_S, overshooting a little", () => {
    const start = { x: 200, y: 0 };
    const target = { x: 0, y: 0 };
    expect(recoilPoint(start, target, 0)).toEqual(start);
    expect(recoilPoint(start, target, RECOIL_S)).toEqual(target);
    const near = recoilPoint(start, target, RECOIL_S * 0.98);
    expect(Math.abs(near.x)).toBeLessThan(8);
    let overshot = false;
    for (let t = 0; t < RECOIL_S; t += 0.005)
      if (recoilPoint(start, target, t).x < 0) overshot = true;
    expect(overshot).toBe(true);
  });
});
