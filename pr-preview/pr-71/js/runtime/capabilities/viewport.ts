// pc-os/viewport — inert viewport-size cap for chrome compartments.
//
// A NO-DOM SES compartment cannot read globalThis.innerWidth/innerHeight; this
// cap reads them host-side and hands back plain numbers. THIN facade delegating
// to activePlatform().input — the DOM engine + the inert {width,height} contract
// live in the platform layer (js/platform/dom/input/viewport-engine.ts +
// js/platform/contract/input.ts). The callback receives only a frozen
// ViewportSize; no Window/Event/ResizeObserver crosses the seam.
import { activePlatform } from "/js/platform/contract/index.ts";
import type { ViewportSize } from "/js/platform/contract/input.ts";

export type { ViewportSize };

/** Read current viewport size from the host realm (CSS px). */
export function size(): ViewportSize {
  return activePlatform().input.viewportSize();
}

/**
 * Register a callback that fires whenever the viewport is resized. Returns a
 * cancel function. `cb` receives only a frozen {@link ViewportSize}.
 */
export function onResize(cb: (s: ViewportSize) => void): () => void {
  return activePlatform().input.onViewportResize(cb);
}
