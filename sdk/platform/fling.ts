// Momentum after a flick: how fast a finger was moving when it lifted, and
// how a scroll that keeps that speed slows down. Pure arithmetic over
// timestamps a host supplies, so it runs headless and any touch host
// (touch-gestures.ts) can use it.
//
// The speed is measured over the finger's last `FLING_WINDOW_MS`, never from
// its last two samples alone: a host that reads input once a turn delivers
// several samples with nearly one timestamp, and their spacing says nothing.
// A finger that stopped before it lifted (no movement in its last
// `FLING_STALL_MS`) has no speed, so a deliberate stop never flings.
//
// The scroll slows the way UIScrollView's normal deceleration does: the
// velocity is multiplied by `FLING_DECELERATION` every millisecond, so it
// falls off exponentially, the distance covered over any span is the exact
// integral of that curve (frame rate does not change where it ends), and it
// stops once slower than `FLING_STOP_VELOCITY`.

/** A velocity, points per millisecond. */
export interface Velocity {
  readonly x: number;
  readonly y: number;
}

/** The span of samples a release velocity is measured over, ms. */
export const FLING_WINDOW_MS = 100;
/** The shortest span of samples a speed is read from, ms. */
export const FLING_MIN_SPAN_MS = 20;
/** A finger still for this long before lifting has no velocity, ms. */
export const FLING_STALL_MS = 50;
/** The slowest release that flings, points per ms (300 pt/s). */
export const FLING_MIN_VELOCITY = 0.3;
/** The fastest fling, points per ms (8000 pt/s). */
export const FLING_MAX_VELOCITY = 8;
/** Velocity kept per millisecond (UIScrollView's normal rate). */
export const FLING_DECELERATION = 0.998;
/** A fling slower than this stops, points per ms (20 pt/s). */
export const FLING_STOP_VELOCITY = 0.02;
/** The longest a fling step counts, ms. A frame that came late (a heavy
 *  repaint) continues the glide from where it was rather than jumping to
 *  where it would be by now: the page never teleports. */
export const FLING_MAX_STEP_MS = 50;

/** The finger's recent positions, and its speed from them. */
export interface VelocityTracker {
  add(time: number, x: number, y: number): void;
  /** The finger's velocity at `now`: over the samples of the last
   *  `FLING_WINDOW_MS` before the newest, zero when the newest is older
   *  than `FLING_STALL_MS` or there is too little to tell. */
  velocity(now: number): Velocity;
  /** Moves every sample by (dx, dy): what is tracked jumped by itself (a
   *  second finger joined, and the point tracked became the centre), and
   *  the jump is no motion. */
  shift(dx: number, dy: number): void;
  clear(): void;
}

export function createVelocityTracker(): VelocityTracker {
  const samples: { time: number; x: number; y: number }[] = [];
  return {
    add(time, x, y) {
      samples.push({ time, x, y });
      // Keep what the window can still use, and the one sample before it
      // (the start of the window's first span).
      while (samples.length > 2) {
        const second = samples[1];
        if (!second || time - second.time <= FLING_WINDOW_MS) break;
        samples.shift();
      }
    },
    velocity(now) {
      const newest = samples.at(-1);
      if (!newest || now - newest.time > FLING_STALL_MS) return { x: 0, y: 0 };
      // The oldest sample in the window; the one before it only when the
      // window's own span is too short to measure (one turn's batch). A
      // finger that sat still and then moved has its old position far
      // outside the window, and that span is no speed.
      let oldest = newest;
      let before: (typeof samples)[number] | null = null;
      for (let index = samples.length - 1; index >= 0; index--) {
        const sample = samples[index];
        if (!sample) break;
        if (newest.time - sample.time > FLING_WINDOW_MS) {
          before = sample;
          break;
        }
        oldest = sample;
      }
      if (newest.time - oldest.time < FLING_MIN_SPAN_MS && before) oldest = before;
      const span = newest.time - oldest.time;
      // Under a millisecond of samples says nothing about speed.
      if (span < 1) return { x: 0, y: 0 };
      return clampVelocity({
        x: (newest.x - oldest.x) / span,
        y: (newest.y - oldest.y) / span,
      });
    },
    shift(dx, dy) {
      for (const sample of samples) {
        sample.x += dx;
        sample.y += dy;
      }
    },
    clear() {
      samples.length = 0;
    },
  };
}

function clampVelocity(velocity: Velocity): Velocity {
  const speed = Math.hypot(velocity.x, velocity.y);
  if (speed <= FLING_MAX_VELOCITY) return velocity;
  const scale = FLING_MAX_VELOCITY / speed;
  return { x: velocity.x * scale, y: velocity.y * scale };
}

/** Whether a release this fast flings. */
export function flings(velocity: Velocity): boolean {
  return Math.hypot(velocity.x, velocity.y) >= FLING_MIN_VELOCITY;
}

/** One step of a fling: how far it moves over `elapsedMs` (at most
 *  `FLING_MAX_STEP_MS`) from `velocity`, the velocity it has after, and
 *  whether it has stopped. */
export function flingStep(
  velocity: Velocity,
  elapsedMs: number,
  deceleration = FLING_DECELERATION,
): {
  readonly dx: number;
  readonly dy: number;
  readonly velocity: Velocity;
  readonly done: boolean;
} {
  const ms = Math.min(Math.max(0, elapsedMs), FLING_MAX_STEP_MS);
  const kept = deceleration ** ms;
  // ∫₀ᵗ v·rˢ ds = v·(rᵗ − 1)/ln r
  const travel = (kept - 1) / Math.log(deceleration);
  const next = { x: velocity.x * kept, y: velocity.y * kept };
  return {
    dx: velocity.x * travel,
    dy: velocity.y * travel,
    velocity: next,
    done: Math.hypot(next.x, next.y) < FLING_STOP_VELOCITY,
  };
}
