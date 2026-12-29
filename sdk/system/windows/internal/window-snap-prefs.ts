// Snap-windows-to-grid preference.
//
// Window drag/resize normally snaps to the 10px desktop cell grid (elastic
// while dragging, hard snap on release). Default ON — the long-standing
// behavior. Appearance settings (and the console knob below) can turn it off
// for free placement. Kept DOM-light so it imports clean under `bun test`.
//
//     yoreSnap.get()       // → true
//     yoreSnap.set(false)  // persists across reloads

import { systemPreference } from "../../../platform/system-preferences.ts";
import { setDevHook } from "../../../platform/dev-hooks.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

const KEY = systemPreference("yore.desktop.snap");

let cached: boolean | null = null;

/** Whether windows snap to the desktop's 10-pixel grid as they move and resize. */
export function snapEnabled(): boolean {
  const stored = readLocalStorage(KEY);
  if (stored === "0") {
    cached = false;
    return false;
  }
  if (stored === "1") {
    cached = true;
    return true;
  }
  if (cached !== null) return cached;
  return true;
}

/** Turns snapping windows to the grid on or off (remembered). */
export function setSnapEnabled(on: boolean): boolean {
  // oxlint-disable-next-line typescript/no-unnecessary-type-conversion -- scripting callers preserve JavaScript truthiness coercion at runtime.
  const v = !!on;
  cached = v;
  writeLocalStorage(KEY, v ? "1" : "0");
  return v;
}

setDevHook("yoreSnap", { get: snapEnabled, set: setSnapEnabled });
