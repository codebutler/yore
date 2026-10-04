import { INTERLACE_STYLE } from "./window-effects-interlace-style.ts";
export { INTERLACE_STYLE, BASE_DURATION } from "./window-effects-interlace-style.ts";
// Interlace — the Cyber FX arrival.
//
// A flat quad of the window's html-in-canvas bitmap, revealed in 2 px bands
// that open outward from the vertical center: even bands lead, odd bands
// trail by `INTERLACE_LAG`, and for the first fifth of the run the sampled
// column jitters sideways like a CRT finding sync. Arrival only — it always
// plays reversed (progress 1→0 = nothing → the whole window), in place of the
// fade's reversed tilt. The band geometry is mirrored on the CPU in
// window-effects-crt-math.ts.

import { type RectLike, runDissolve } from "./dom/window-effects-dissolve.ts";

/** Play the arrival over `rect` from `snapshot` (the window's host bitmap). */
export function runInterlace(
  snapshot: HTMLCanvasElement,
  rect: RectLike,
  opts: { duration?: number } = {},
): Promise<boolean> {
  return runDissolve(INTERLACE_STYLE, snapshot, rect, { ...opts, reverse: true });
}
