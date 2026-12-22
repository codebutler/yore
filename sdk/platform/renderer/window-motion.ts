export const WINDOW_MORPH_CURVE = [0.2, 0.85, 0.3, 1] as const;
/** Shared frame motion values. Renderers realize these with their own clocks. */
export const WINDOW_FRAME_MOTION = {
  backgroundMs: 200,
  settleMs: 160,
  settleCleanupMs: 200,
  collapseMs: 150,
  collapseCleanupMs: 200,
} as const;

/** CSS `ease-in-out`, used when a window moves to an authored position. */
export const WINDOW_MOVE_CURVE = [0.42, 0, 0.58, 1] as const;

/** CSS `ease`, the curve a window rolls up and down on. */
export const WINDOW_COLLAPSE_CURVE = [0.25, 0.1, 0.25, 1] as const;

function bezierProgress(
  progress: number,
  curve: readonly [number, number, number, number],
): number {
  const [x1, y1, x2, y2] = curve;
  const sample = (t: number, a: number, b: number) =>
    3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  let low = 0,
    high = 1;
  for (let i = 0; i < 24; i++) {
    const t = (low + high) / 2;
    if (sample(t, x1, x2) < progress) low = t;
    else high = t;
  }
  return sample((low + high) / 2, y1, y2);
}

/** How long a paced window (`WindowFramePacer`) takes at least to its next
 *  size, on `WINDOW_MOVE_CURVE`: no step of it is a leap, however few of them
 *  its program draws. */
export const WINDOW_PACED_MORPH_MS = 320;
/** How far one step may take it: as far as the time since the last, and by
 *  half of what a slow program takes beyond this. */
export const PACED_STEP_MS = 40;
/** The longest step: a picture that comes late is not caught up with. */
const PACED_LEAP_MS = 60;

export const windowPacedStep = (since: number): number =>
  since <= PACED_STEP_MS ? since : Math.min(PACED_LEAP_MS, Math.max(PACED_STEP_MS, since / 2));

/** Invert the curve's time axis, matching the browser transition. */
export function windowMorphProgress(progress: number): number {
  return bezierProgress(progress, WINDOW_MORPH_CURVE);
}

export function windowMoveProgress(progress: number): number {
  return bezierProgress(progress, WINDOW_MOVE_CURVE);
}

export function windowCollapseProgress(progress: number): number {
  return bezierProgress(progress, WINDOW_COLLAPSE_CURVE);
}
