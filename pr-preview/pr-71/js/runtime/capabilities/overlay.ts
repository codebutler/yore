// pc-os/overlay — body-level toast notifications for chrome compartments.
//
// Lets a chrome compartment surface a transient body-level toast ABOVE all
// windows, without holding any DOM reference. The compartment supplies only
// scalar strings, an optional numeric duration, and an optional argument-less
// callback; the active platform's OverlayHost owns the actual surface.
//
// ELEVATED CAP (chrome-only): regular apps use pc-os/dialog for in-dialog
// messaging; this surface-level toast is desktop-chrome UI.
//
// This facade is a THIN delegation to activePlatform().overlay — the inert
// ToastOpts/ToastHandle contract + the SES membrane live in the contract +
// the DOM engine (js/platform/dom/surfaces/overlay-engine.ts). The compartment
// imports this facade via the SES module map; every value it passes/receives is
// a scalar or an argument-less inert callback, so nothing host-derived crosses
// the seam.
import { activePlatform } from "/js/platform/contract/index.ts";
import type { ToastOpts, ToastHandle } from "/js/platform/contract/overlay.ts";

export type { ToastOpts, ToastHandle };

/** Show a transient toast above all windows. Returns a dismiss handle. */
export function toast(opts: ToastOpts): ToastHandle {
  return activePlatform().overlay.toast(opts);
}
