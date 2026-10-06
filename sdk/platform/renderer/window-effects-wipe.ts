import { WIPE_STYLE } from "./window-effects-wipe-style.ts";
export { WIPE_STYLE, BASE_DURATION } from "./window-effects-wipe-style.ts";
// Wipe — the Cyber FX close: a CRT switching off.
//
// A flat quad of the window's html-in-canvas bitmap squashes toward its
// vertical center, brightening toward white as the band thins, until only a
// 2 px line is left; the line then shrinks toward the horizontal center and
// fades. No front, so the closing control's origin is ignored. The geometry
// is mirrored on the CPU in window-effects-crt-math.ts.

import { type RectLike, runDissolve } from "./dom/window-effects-dissolve.ts";

/** Wipe `snapshot` (a window's host bitmap) away over `rect`. */
export function runWipe(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null } = {},
): Promise<boolean> {
  return runDissolve(WIPE_STYLE, snapshot, rect, { duration: opts.duration });
}
