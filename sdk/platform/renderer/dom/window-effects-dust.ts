import { DUST_STYLE } from "../window-effects-dust-style.ts";
export { DUST_STYLE, BASE_DURATION } from "../window-effects-dust-style.ts";
// Dust — the Thanos snap: the window turns to dust and blows away.
//
// Built on the burn engine (`window-effects-dissolve.ts` owns the stage,
// buffers and rAF loop), but with no quad: the window is tiled into a grid of
// square motes, and the motes ARE the picture. Each one samples exactly its
// own cell of the window's frozen bitmap, so at rest the grid is
// pixel-identical to the window. When the front reaches a cell — out from the
// close button, or left-to-right when nothing on screen asked for the close —
// that cell's mote lifts off and drifts up and to the right on a light wind,
// shrinking and rounding into a speck before it fades. Nothing disappears
// except by leaving as dust.
//
// (The first version faded a quad under a noise mask and scattered a few
// thousand independent motes on top; the motes covered a fraction of the
// area and none of them came from the pixels vanishing beside them, so the
// window visibly wiped away while unrelated dust floated past.)
//
// Motes sample the window texture in the FRAGMENT shader (WebGL1 may give a
// vertex shader zero texture units — sampling there would silently draw
// nothing). Normal (premultiplied) blending, since dust is matter, not light.

import { type RectLike, runDissolve } from "./window-effects-dissolve.ts";

/**
 * Turn `snapshot` (a window's host bitmap) to dust over `rect`, in viewport
 * pixels. With `origin` (the closing control's rect, viewport px) the dust
 * spreads out from it; without, it sweeps left to right. Resolves when the
 * last mote fades. See `runDissolve` for the shared contract.
 */
export function runDust(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number; origin?: RectLike | null } = {},
): Promise<boolean> {
  return runDissolve(DUST_STYLE, snapshot, rect, opts);
}
