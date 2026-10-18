// A window's presence: how much of it shows (alpha) and how far it is tipped
// back (tilt), decided once from its frame state for every renderer.
//
// A window arrives tipped slightly back, hinged on its top edge, and clear,
// settling flat as it fills in; it leaves the same way in reverse. An
// ordinary window that is not the active one rests a little translucent.
// The DOM frame draws this with a Web Animation, the html-in-canvas
// compositor steps the alpha into its blit, and the window-effect overlays
// draw the tilt; all of them take the values and the timing from here.

import { animationDuration } from "./animation-duration.ts";
import { FRAME_INACTIVE_OPACITY } from "./frame-defaults.ts";

export const WINDOW_PRESENCE = Object.freeze({
  /** Arriving (and every change while shown, such as activation). */
  arriveMs: 500,
  /** Leaving. */
  leaveMs: 250,
  /** The tilt a window arrives from and leaves to. */
  tilt: Object.freeze({ degrees: 6, perspective: 1200 }),
  /** CSS `ease`: the curve the DOM frame has always used. */
  easing: Object.freeze([0.25, 0.1, 0.25, 1] as const),
  /** An ordinary window that is not the active one. */
  inactiveAlpha: FRAME_INACTIVE_OPACITY,
});

/** The frame state presence reads. */
export interface PresenceState {
  readonly visible: boolean;
  /** The accepted active state; undefined before the frame has one. */
  readonly active: boolean | undefined;
  /** A dialog never takes the active state, so it never reads as inactive. */
  readonly dialog: boolean;
}

/** Where a window's presence is heading: `alpha` 0…1, `tilt` 0 (flat) …
 *  1 (tipped back by `WINDOW_PRESENCE.tilt`). */
export interface Presence {
  readonly alpha: number;
  readonly tilt: number;
}

export function presenceTarget(state: PresenceState): Presence {
  if (!state.visible) return { alpha: 0, tilt: 1 };
  if (state.active === false && !state.dialog)
    return { alpha: WINDOW_PRESENCE.inactiveAlpha, tilt: 0 };
  return { alpha: 1, tilt: 0 };
}

/** How long the change to `target` takes: the duration belongs to the state
 *  being entered (arriving or shown, or leaving), scaled by the user's
 *  animation speed (0 under reduced motion). */
export function presenceDuration(target: Presence): number {
  return animationDuration(target.alpha > 0 ? WINDOW_PRESENCE.arriveMs : WINDOW_PRESENCE.leaveMs);
}

/** A cubic Bézier timing curve through (0,0) and (1,1), as CSS defines it. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const by = (t: number) => 3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;
  const dx = (t: number) =>
    3 * (1 - t) * (1 - t) * x1 + 6 * (1 - t) * t * (x2 - x1) + 3 * t * t * (1 - x2);
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const error = bx(t) - x;
      if (Math.abs(error) < 1e-6) break;
      const slope = dx(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    // Newton can leave [0, 1] on a flat stretch; bisect from there.
    if (t < 0 || t > 1 || Math.abs(bx(t) - x) > 1e-4) {
      let lo = 0;
      let hi = 1;
      t = x;
      for (let i = 0; i < 40; i++) {
        if (bx(t) < x) lo = t;
        else hi = t;
        t = (lo + hi) / 2;
      }
    }
    return by(t);
  };
}

export const presenceEase = cubicBezier(...WINDOW_PRESENCE.easing);

/** The presence `elapsedMs` into a change from `from` to `to` that takes
 *  `durationMs`, along `WINDOW_PRESENCE.easing`. */
export function presenceSample(
  from: Presence,
  to: Presence,
  elapsedMs: number,
  durationMs: number,
): Presence {
  if (durationMs <= 0 || elapsedMs >= durationMs) return to;
  const p = presenceEase(Math.max(0, elapsedMs) / durationMs);
  return {
    alpha: from.alpha + (to.alpha - from.alpha) * p,
    tilt: from.tilt + (to.tilt - from.tilt) * p,
  };
}
