import { FADE_STYLE } from "./window-effects-fade-style.ts";
export {
  FADE_STYLE,
  BASE_DURATION,
  TILT_DEGREES,
  TILT_PERSPECTIVE,
} from "./window-effects-fade-style.ts";
// Fade — the plain close, with a slight backward tilt.
//
// No front, no particles: the window's frozen html-in-canvas bitmap is drawn
// as a quad that hinges on its top edge, tips its bottom a few degrees away
// from the viewer, and goes transparent. Played in reverse it is how a
// window ARRIVES — tipped back and clear, settling flat as it fills in.
// Under hosts this replaces the compositor's own alpha fade (which is a 2D
// blit and cannot tilt); without hosts the frame's `.fade-in` CSS transition
// draws the identical picture (`WINDOW_FRAME_CSS` in window-frame-renderer.ts
// — keep the two in step).

import { type RectLike, runDissolve } from "./dom/window-effects-dissolve.ts";

/** Leaving. Arrival passes its own (longer) duration — see dom-window-effects. */
/**
 * Fade `snapshot` (a window's host bitmap) out over `rect`, tipping back as
 * it goes; `reverse: true` plays the arrival instead. See `runDissolve`.
 */
export function runFade(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null; reverse?: boolean } = {},
): Promise<boolean> {
  return runDissolve(FADE_STYLE, snapshot, rect, opts);
}
