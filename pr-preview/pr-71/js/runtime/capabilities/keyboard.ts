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

export type { KeyEvent };

/** Push a named global handler onto the broker stack. Returns an unregister fn.
 *  The handler receives a KeyEvent (inert plain-data projection), NOT the raw
 *  KeyboardEvent. */
export function pushHandler(name: string, handler: (e: KeyEvent) => boolean): () => void {
  return activePlatform().input.pushHandler(name, handler);
}

/** Register a key handler scoped to a window (served first when that window is
 *  active). Replaces any prior handler for that window. Returns an unregister fn. */
export function pushWindowHandler(
  instanceKey: string,
  handler: (e: KeyEvent) => boolean,
): () => void {
  return activePlatform().input.pushWindowHandler(instanceKey, handler);
}

/** True when there is a currently active/focused window. Global shortcut
 *  handlers operating on desktop state should bail when this is true. */
export function hasActiveWindow(): boolean {
  return activePlatform().input.hasActiveWindow();
}

/** True when the focused element is a text input where the user is typing.
 *  Global shortcut handlers binding plain letters/space should bail early. */
export function isTextInput(e?: KeyEvent): boolean {
  return activePlatform().input.isTextInput(e);
}

/** Install the single capture-phase document keydown listener. Idempotent.
 *  `getActiveWindowKey` is a live-getter from the window-manager. */
export function installKeyboardBroker(getActiveWindowKey: () => string | null): void {
  activePlatform().input.installKeyboardBroker(getActiveWindowKey);
}

/** Remove a window's key handler without going through the unregister fn.
 *  Called by the window-manager when a window closes. */
export function removeWindowHandler(instanceKey: string): void {
  activePlatform().input.removeWindowHandler(instanceKey);
}
