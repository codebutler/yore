// pc-os/pointer — inert drag-session + rubber-band marquee, exposed to chrome
// compartments via the elevated SES module map.
//
// THIN facade delegating to activePlatform().input — the two host-owned gesture
// engines (window-level pointermove/up listeners + getBoundingClientRect
// hit-testing) live in js/platform/dom/input/pointer-engine.ts, and the inert
// DragPoint/MarqueeRect/MarqueeTarget/DragOpts/MarqueeOpts vocabulary lives in
// js/platform/contract/input.ts. All inputs/outputs are NUMBERS or string ids —
// NO DOM event, Element, Node, or host object crosses the membrane.
import { activePlatform } from "/js/platform/contract/index.ts";
import type { DragPoint, MarqueeRect, MarqueeTarget, DragOpts, MarqueeOpts } from "/js/platform/contract/input.ts";

export type { DragPoint, MarqueeRect, MarqueeTarget, DragOpts, MarqueeOpts };

/**
 * Begin a pointer drag session. The chrome calls this from inside its existing
 * `onPointerDown` handler (which already received the SynthEvent's numeric
 * clientX/clientY/pointerId). Returns a cancel function.
 */
export function beginDrag(opts: DragOpts): () => void {
  return activePlatform().input.beginDrag(opts);
}

/**
 * Begin a rubber-band marquee selection. The host runs the gesture loop, paints
 * the band, hit-tests against caller-supplied targets, and calls
 * `onUpdate(rect, hitIds)` per frame. Returns a cancel function.
 */
export function beginMarquee(opts: MarqueeOpts): () => void {
  return activePlatform().input.beginMarquee(opts);
}
