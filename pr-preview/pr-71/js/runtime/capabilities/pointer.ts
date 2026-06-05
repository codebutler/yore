// pc-os/pointer — the host-owned pointer drag source, exposed to chrome
// compartments via the elevated SES module map.
//
// THIN facade delegating to activePlatform().input — the host-owned drag gesture
// (window-level pointermove/up listeners) lives in
// js/platform/dom/input/pointer-engine.ts, and the inert DragPoint/DragOpts
// vocabulary lives in js/platform/contract/input.ts. All inputs/outputs are
// NUMBERS — NO DOM event, Element, Node, or host object crosses the membrane.
//
// Higher-level pointer gestures (rubber-band marquee) are NOT here: they are
// composed ABOVE the platform from this drag source + inert widgets — see the
// Marquee widget (js/ui) the desktop drives.
import { activePlatform } from "/js/platform/contract/index.ts";
import type { DragPoint, DragOpts } from "/js/platform/contract/input.ts";

export type { DragPoint, DragOpts };

/**
 * Begin a pointer drag session. The chrome calls this from inside its existing
 * `onPointerDown` handler (which already received the SynthEvent's numeric
 * clientX/clientY/pointerId). Returns a cancel function.
 */
export function beginDrag(opts: DragOpts): () => void {
  return activePlatform().input.beginDrag(opts);
}
