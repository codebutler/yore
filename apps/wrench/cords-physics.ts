// Cord physics (F16 § 8.3): a cord is a rope of fixed-length segments with
// pinned ends, integrated by Verlet — gravity sag, a swing when an end moves,
// damping, and sleep once it has settled so an idle form costs nothing. A
// pulse rides the rope when an IDE run reports the binding fired; a cord
// snapping on bounces; a cancelled connect drag recoils to where it came
// from. A leaf with no imports but the geometry, so the painter worker
// (cords-worker.ts) runs it and bun tests it headless.

import { catenary, polylineLength, restLength, segmentsFor, type Point } from "./cords-geometry.ts";

/** Gravity, px/s², before the display scale. */
export const GRAVITY = 1200;
/** The fixed integration step, s. */
export const STEP = 1 / 120;
/** At most this many steps per frame: a slow frame is clamped, never caught up. */
export const MAX_STEPS = 4;
/** Distance-constraint relaxation passes per step. */
export const PASSES = 6;
/** Velocity kept per step. */
export const DAMPING = 0.985;
/** An end moved this far wakes its cord. */
export const WAKE_PX = 0.5;
/** Every point moving less than this, for `SLEEP_FRAMES` frames, sleeps. */
export const STILL_PX = 0.02;
export const SLEEP_FRAMES = 30;
/** The snap-on bounce: an impulse along the chord's normal, px/s. */
export const BOUNCE = 240;
/** A pulse's length along the rope, px, and its speed, px/s. */
export const PULSE_LENGTH = 40;
export const PULSE_SPEED = 600;
/** Pulses on one cord closer than this coalesce. */
export const PULSE_GAP_S = 0.1;
/** A recoil's time to settle, s, and its damping ratio. */
export const RECOIL_S = 0.18;
export const RECOIL_ZETA = 0.6;

/** One cord's rope: `n` segments, `n + 1` points, the ends pinned. */
export interface Rope {
  readonly n: number;
  readonly x: Float64Array;
  readonly y: Float64Array;
  /** Last step's positions (Verlet keeps velocity as a difference). */
  readonly px: Float64Array;
  readonly py: Float64Array;
  /** One segment's rest length. */
  rest: number;
  from: Point;
  to: Point;
  /** Frames in a row with every point still; asleep past `SLEEP_FRAMES`. */
  still: number;
  asleep: boolean;
  /** Time not yet stepped (a frame's remainder). */
  accumulator: number;
  /** Each pulse's head, as arc length from `from`. */
  pulses: number[];
  /** The clock (s) of the last pulse, for coalescing. */
  lastPulse: number;
}

/** A rope hung between `from` and `to`, at rest in its catenary. */
export function createRope(from: Point, to: Point, slack = 0.12): Rope {
  const chord = Math.hypot(to.x - from.x, to.y - from.y);
  const n = segmentsFor(chord);
  const points = catenary(from, to, slack, n);
  const x = new Float64Array(n + 1);
  const y = new Float64Array(n + 1);
  points.forEach((p, i) => {
    x[i] = p.x;
    y[i] = p.y;
  });
  return {
    n,
    x,
    y,
    px: new Float64Array(x),
    py: new Float64Array(y),
    rest: restLength(chord, slack) / n,
    from,
    to,
    still: SLEEP_FRAMES,
    asleep: true,
    accumulator: 0,
    pulses: [],
    lastPulse: -Infinity,
  };
}

/** Re-pins the ends. An end that moved more than `WAKE_PX` wakes the rope
 *  (the rest length follows the new chord, so a rebound cord fits). Returns
 *  whether it woke. */
export function pinRope(rope: Rope, from: Point, to: Point, slack = 0.12): boolean {
  const moved =
    Math.hypot(from.x - rope.from.x, from.y - rope.from.y) > WAKE_PX ||
    Math.hypot(to.x - rope.to.x, to.y - rope.to.y) > WAKE_PX;
  rope.from = from;
  rope.to = to;
  rope.x[0] = from.x;
  rope.y[0] = from.y;
  rope.x[rope.n] = to.x;
  rope.y[rope.n] = to.y;
  if (moved) {
    const chord = Math.hypot(to.x - from.x, to.y - from.y);
    rope.rest = restLength(chord, slack) / rope.n;
    wake(rope);
  }
  return moved;
}

/** Wakes a rope: it is stepped again until it settles. */
export function wake(rope: Rope): void {
  rope.asleep = false;
  rope.still = 0;
}

/**
 * One display frame: `elapsed` seconds of fixed steps (at most `MAX_STEPS`;
 * the rest of a slow frame is dropped), each a Verlet integration of the
 * interior points under gravity, damped, then `PASSES` relaxations of the
 * segment lengths with the ends pinned. Pulses advance. A rope whose every
 * point moved less than `STILL_PX` for `SLEEP_FRAMES` frames falls asleep.
 * Returns whether anything moved this frame.
 */
export function stepRope(rope: Rope, elapsed: number, gravity = GRAVITY): boolean {
  if (rope.asleep) return false;
  rope.accumulator = Math.min(rope.accumulator + Math.max(0, elapsed), STEP * MAX_STEPS);
  const steps = Math.floor(rope.accumulator / STEP);
  rope.accumulator -= steps * STEP;
  const { n, x, y, px, py } = rope;
  const before = new Float64Array(x);
  const beforeY = new Float64Array(y);
  for (let s = 0; s < steps; s++) {
    for (let i = 1; i < n; i++) {
      const vx = (cordValueAt(x, i) - cordValueAt(px, i)) * DAMPING;
      const vy = (cordValueAt(y, i) - cordValueAt(py, i)) * DAMPING + gravity * STEP * STEP;
      px[i] = cordValueAt(x, i);
      py[i] = cordValueAt(y, i);
      x[i] = cordValueAt(x, i) + vx;
      y[i] = cordValueAt(y, i) + vy;
    }
    for (let pass = 0; pass < PASSES; pass++) {
      x[0] = rope.from.x;
      y[0] = rope.from.y;
      x[n] = rope.to.x;
      y[n] = rope.to.y;
      for (let i = 0; i < n; i++) {
        const dx = cordValueAt(x, i + 1) - cordValueAt(x, i);
        const dy = cordValueAt(y, i + 1) - cordValueAt(y, i);
        const d = Math.hypot(dx, dy) || 1e-9;
        const diff = (d - rope.rest) / d;
        const w0 = i === 0 ? 0 : 0.5;
        const w1 = i + 1 === n ? 0 : 0.5;
        const k = w0 + w1 || 1;
        x[i] = cordValueAt(x, i) + (dx * diff * w0) / k;
        y[i] = cordValueAt(y, i) + (dy * diff * w0) / k;
        x[i + 1] = cordValueAt(x, i + 1) - (dx * diff * w1) / k;
        y[i + 1] = cordValueAt(y, i + 1) - (dy * diff * w1) / k;
      }
    }
    x[0] = rope.from.x;
    y[0] = rope.from.y;
    x[n] = rope.to.x;
    y[n] = rope.to.y;
  }
  let moved = 0;
  for (let i = 0; i <= n; i++)
    moved = Math.max(
      moved,
      Math.abs(cordValueAt(x, i) - cordValueAt(before, i)),
      Math.abs(cordValueAt(y, i) - cordValueAt(beforeY, i)),
    );
  if (steps > 0 && moved < STILL_PX) rope.still++;
  else if (steps > 0) rope.still = 0;
  // Pulses travel on; one past the end is spent.
  if (rope.pulses.length) {
    const length = ropeLength(rope);
    rope.pulses = rope.pulses
      .map((head) => head + PULSE_SPEED * elapsed)
      .filter((head) => head - PULSE_LENGTH < length);
  }
  if (rope.still >= SLEEP_FRAMES && !rope.pulses.length) rope.asleep = true;
  return moved >= STILL_PX || rope.pulses.length > 0;
}

/** The snap-on bounce: an impulse of `speed` px/s along the chord's normal,
 *  strongest at the middle of the rope. Wakes it. */
export function bounceRope(rope: Rope, speed = BOUNCE): void {
  const dx = rope.to.x - rope.from.x;
  const dy = rope.to.y - rope.from.y;
  const d = Math.hypot(dx, dy) || 1;
  // The normal pointing up the screen for a left-to-right chord.
  const nx = dy / d;
  const ny = -dx / d;
  for (let i = 1; i < rope.n; i++) {
    const w = Math.sin((Math.PI * i) / rope.n);
    rope.px[i] = cordValueAt(rope.px, i) + nx * speed * STEP * w;
    rope.py[i] = cordValueAt(rope.py, i) + ny * speed * STEP * w;
  }
  wake(rope);
}

/** Starts a pulse at the source end (coalesced: one per `PULSE_GAP_S`).
 *  `now` is the rope's clock, s. Wakes it. Returns whether one started. */
export function pulseRope(rope: Rope, now: number): boolean {
  if (now - rope.lastPulse < PULSE_GAP_S) return false;
  rope.lastPulse = now;
  rope.pulses.push(0);
  wake(rope);
  return true;
}

/** The rope's points, `from` first. */
export function ropePoints(rope: Rope): Point[] {
  const out: Point[] = [];
  for (let i = 0; i <= rope.n; i++)
    out.push({ x: cordValueAt(rope.x, i), y: cordValueAt(rope.y, i) });
  return out;
}

/** The rope's length along its segments. */
export function ropeLength(rope: Rope): number {
  return polylineLength(ropePoints(rope));
}

/** The point `distance` px along the rope from `from` (clamped to the ends). */
export function pointAlong(points: readonly Point[], distance: number): Point {
  if (points.length === 0) return { x: 0, y: 0 };
  if (distance <= 0) return cordValueAt(points, 0);
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = cordValueAt(points, i - 1);
    const b = cordValueAt(points, i);
    const step = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + step >= distance) {
      const t = step === 0 ? 0 : (distance - walked) / step;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    walked += step;
  }
  return cordValueAt(points, points.length - 1);
}

/**
 * A recoil (§ 8.3): where a free end is `t` seconds after it was let go at
 * `start`, springing back to `target` as an underdamped spring (ratio
 * `RECOIL_ZETA`) that has settled by `RECOIL_S`. Past that it is `target`.
 */
export function recoilPoint(start: Point, target: Point, t: number): Point {
  if (t >= RECOIL_S) return target;
  const zeta = RECOIL_ZETA;
  // Settled (under 2 % of the way out) at RECOIL_S: e^(−ζωT) = e^(−4).
  const omega = 4 / (zeta * RECOIL_S);
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const decay = Math.exp(-zeta * omega * t);
  const k = decay * (Math.cos(wd * t) + (zeta / Math.sqrt(1 - zeta * zeta)) * Math.sin(wd * t));
  return { x: target.x + (start.x - target.x) * k, y: target.y + (start.y - target.y) * k };
}

/** Cord point and coordinate tables are dense; preserve each indexed read once. */
function cordValueAt<T>(values: ArrayLike<T>, index: number): T {
  const value = values[index];
  if (value === undefined) throw new RangeError("Cord table index is missing");
  return value;
}
