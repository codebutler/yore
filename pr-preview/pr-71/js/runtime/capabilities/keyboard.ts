// pc-os/keyboard — capture-phase global keyboard broker, exposed to app
// compartments via the SES module map.
//
// THIN facade delegating to activePlatform().input — the broker (the single
// document-level capture-phase listener, the handler stack + per-window routing,
// and the raw-event projection that closes the SES escape) lives in
// js/platform/dom/input/keyboard-engine.ts; the inert KeyEvent shape lives in
// js/platform/contract/input.ts. App handlers receive a frozen KeyEvent, NEVER
// the raw KeyboardEvent — the raw event stays host-side in the engine.
//
// Host-realm callers (boot, window wiring, menu nav) call these the same way;
// the facade is a plain ES module, not SES-only.
//
// Usage (app compartment via require("pc-os/keyboard")):
//   const off = pushHandler("myapp", (e) => {
//     if (e.key === "Escape") { closeMenu(); return true; }
//   });
//   off(); // unregister when the component closes
import { activePlatform } from "/js/platform/contract/index.ts";
import type { KeyEvent } from "/js/platform/contract/input.ts";
// The handler-stack + per-window-routing + dispatch-ordering POLICY is agnostic
// (js/runtime/input/keyboard-broker.ts); it consumes the platform's capture-phase
// keydown SOURCE (activePlatform().input.onKeyDown). This facade re-exports the
// broker for app/host callers; only isTextInput is a direct platform-source read.
import {
  pushHandler, pushWindowHandler, hasActiveWindow,
  installKeyboardBroker, removeWindowHandler,
} from "/js/runtime/input/keyboard-broker.ts";

export type { KeyEvent };
export { pushHandler, pushWindowHandler, hasActiveWindow, installKeyboardBroker, removeWindowHandler };

/** True when the focused element is a text input where the user is typing.
 *  Global shortcut handlers binding plain letters/space should bail early. */
export function isTextInput(e?: KeyEvent): boolean {
  return activePlatform().input.isTextInput(e);
}
