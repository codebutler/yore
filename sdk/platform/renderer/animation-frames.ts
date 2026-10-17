// The looping widget animations (`PaintState.animation`) as values both
// renderers read: the DOM runs them as Web Animations from `animationFrames`,
// Skia samples `animationSample` at the time it paints. One table, so the two
// cannot drift. Every one stills under reduced motion.

import type { PaintState, ThemeColor } from "./types.ts";

export type LoopAnimation = NonNullable<PaintState["animation"]>;

/** The keyframes of each kind: offsets with the values a frame holds. */
export const ANIMATION_FRAMES = {
  /** A waiting light: dims and brightens. */
  pulse: { opacity: [0.85, 1, 0.85] },
  /** A taskbar button asking for attention: fades and swells. */
  attention: { opacity: [1, 0.6, 1], scale: [1, 1.3, 1] },
  /** The background between its two colours (0: `from`, 1: `to`). */
  "background-pulse": { mix: [0, 1, 0] },
} as const;

/** CSS's ease-in-out, cubic-bezier(0.42, 0, 0.58, 1), at `x` (0–1). */
export function easeInOut(x: number): number {
  // Solve the curve's x(t) = x by bisection, then return y(t).
  const bezier = (t: number, a: number, b: number) =>
    3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  let lo = 0,
    hi = 1,
    t = x;
  for (let i = 0; i < 24; i++) {
    t = (lo + hi) / 2;
    if (bezier(t, 0.42, 0.58) < x) lo = t;
    else hi = t;
  }
  return bezier(t, 0, 1);
}

/** A three-frame loop (start, middle, end) eased between frames at `phase`. */
function threeFrame(values: readonly [number, number, number], phase: number): number {
  const half = phase < 0.5;
  const u = easeInOut(half ? phase * 2 : (phase - 0.5) * 2);
  const [a, b] = half ? [values[0], values[1]] : [values[1], values[2]];
  return a + (b - a) * u;
}

/** What a looping animation applies at `elapsedMs` since it started:
 *  an opacity factor, a scale about the box's centre, a sideways shift as a
 *  fraction of the box's width, and (background-pulse) how far the
 *  background is from `from` to `to`. Spin is its own matrix (spinMatrix). */
export interface AnimationSample {
  readonly opacity?: number;
  readonly scale?: number;
  readonly translateX?: number;
  readonly mix?: number;
}

export function animationSample(animation: LoopAnimation, elapsedMs: number): AnimationSample {
  const phase =
    (((elapsedMs % animation.durationMs) + animation.durationMs) % animation.durationMs) /
    animation.durationMs;
  switch (animation.kind) {
    case "marquee":
      // steps(n), jump-end: n equal jumps across half the strip's width.
      return { translateX: -0.5 * (Math.floor(phase * animation.steps) / animation.steps) };
    case "pulse":
      return { opacity: threeFrame(ANIMATION_FRAMES.pulse.opacity, phase) };
    case "attention":
      return {
        opacity: threeFrame(ANIMATION_FRAMES.attention.opacity, phase),
        scale: threeFrame(ANIMATION_FRAMES.attention.scale, phase),
      };
    case "background-pulse":
      return { mix: threeFrame(ANIMATION_FRAMES["background-pulse"].mix, phase) };
    case "spin":
      return {};
  }
}

/** The background a pulse shows at `mix` (0: `from`, 1: `to`). */
export function pulseBackground(
  animation: Extract<LoopAnimation, { kind: "background-pulse" }>,
  mix: number,
): ThemeColor {
  if (mix <= 0) return animation.from;
  if (mix >= 1) return animation.to;
  return { mix: [animation.to, animation.from], ratio: mix };
}
