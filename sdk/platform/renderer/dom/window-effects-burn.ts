import { BURN_STYLE } from "../window-effects-burn-style.ts";
export { BURN_STYLE, BASE_DURATION } from "../window-effects-burn-style.ts";
// Burn — Compiz's "close window with fire".
//
// The window's warm html-in-canvas bitmap is torn up by a noise-thresholded
// dissolve that spreads out from the control that closed the window (the
// titlebar close button) — or, with no such control (keyboard, menu, app
// code), sweeps bottom-to-top — charring and igniting the edge as it goes,
// while a few hundred additive embers peel off the burn line and drift up.
// Two passes on the shared dissolve overlay (`window-effects-dissolve.ts`,
// which owns the stage, buffers, noise tile and rAF loop):
//
//   1. the window quad — `discard` everything the front has consumed, darken
//      the paper just ahead of it, add a hot rim right at it;
//   2. the particles — `gl.POINTS`, each with a fixed seed, igniting when the
//      front reaches its row. Their whole life is computed in the vertex
//      shader from one uniform, so there is zero per-frame CPU work.

import { type RectLike, runDissolve } from "./window-effects-dissolve.ts";

/**
 * Burn `snapshot` (a window's host bitmap) away over `rect`, in viewport
 * pixels. With `origin` (the closing control's rect, viewport px) the fire
 * spreads out from it; without, it climbs from the bottom edge. Resolves when
 * the last ember dies. See `runDissolve` for the shared contract.
 */
export function runBurn(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null } = {},
): Promise<boolean> {
  return runDissolve(BURN_STYLE, snapshot, rect, opts);
}
