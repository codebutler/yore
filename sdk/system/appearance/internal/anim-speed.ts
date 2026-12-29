// Animation speed control — a global multiplier for the compositor effects
// (genie minimize/restore, the desktop cube). Two ways to slow things down:
//
//   • Hold Shift while triggering the gesture → momentary slow-motion
//     (macOS-style "Shift+minimize"). Tracked live from the keyboard.
//   • A persistent global multiplier, for when you want everything slow:
//       cbAnim.set(4)   // 4× slower, persists across reloads
//       cbAnim.set(1)   // back to normal
//       cbAnim.get()    // current factor
//     Also exposed on `window.cbAnim` so it's reachable from the console.
//
// Effects call `animDuration(baseMs)` to get the scaled duration; they don't
// need to know about either input. Kept DOM-light so it imports clean under
// `bun test` — the live-Shift listener only attaches when a real window exists.

import { systemPreference } from "../../../platform/system-preferences.ts";
import { setDevHook } from "../../../platform/dev-hooks.ts";
import { onGlobalKeys, onWindowBlur } from "../../../platform/input.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";
import { setAnimationDurationProvider } from "../../../platform/renderer/animation-duration.ts";
import { prefersReducedMotion } from "../../../platform/preferences.ts";

const STORE_KEY = systemPreference("yore.anim.scale");
const SHIFT_FACTOR = 6; // how much Shift-held slows things
const MIN = 0.1;
const MAX = 30;

let scale = 1;
let shiftHeld = false;

function load() {
  const v = parseFloat(readLocalStorage(STORE_KEY) || "");
  if (Number.isFinite(v) && v > 0) scale = Math.min(MAX, Math.max(MIN, v));
}

// Persistent global multiplier.
export function animScale() {
  return scale;
}

export function setAnimScale(n: number | string) {
  const v = Math.min(MAX, Math.max(MIN, Number(n) || 1));
  scale = v;
  writeLocalStorage(STORE_KEY, String(v));
  return v;
}

// True while Shift is held — momentary slow-motion for the next gesture.
export function shiftSlow() {
  return shiftHeld;
}

// The one call effects make: base duration → scaled by the global multiplier
// and (if Shift is down right now) the slow-motion factor. Reduced motion
// makes every effect complete on its next frame: 1 ms, not 0 — the dissolve
// engine divides by the duration and 0/0 never finishes.
export function animDuration(baseMs: number) {
  if (prefersReducedMotion()) return 1;
  return baseMs * scale * (shiftHeld ? SHIFT_FACTOR : 1);
}

setAnimationDurationProvider(animDuration);

load();
// Track Shift live so an effect can read shiftSlow() at the instant it starts
// — works whether the gesture was a click (Shift held on the mouse) or a key.
onGlobalKeys((event) => {
  if (event.key === "Shift") shiftHeld = event.kind === "down";
});
// Releasing focus (blur) can swallow the keyup — clear to avoid a stuck slow.
onWindowBlur(() => {
  shiftHeld = false;
});
setDevHook("cbAnim", { get: animScale, set: setAnimScale, SHIFT_FACTOR });
