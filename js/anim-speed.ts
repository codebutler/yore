// Animation speed control — a global multiplier for the html-canvas effects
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

const STORE_KEY = "yore.anim.scale";
const SHIFT_FACTOR = 6; // how much Shift-held slows things
const MIN = 0.1;
const MAX = 30;

let scale = 1;
let shiftHeld = false;

function load() {
  try {
    const v = parseFloat(localStorage.getItem(STORE_KEY) || "");
    if (Number.isFinite(v) && v > 0) scale = Math.min(MAX, Math.max(MIN, v));
  } catch {
    // no localStorage (headless tests) — stay at default
  }
}

// Persistent global multiplier.
export function animScale() {
  return scale;
}

export function setAnimScale(n: unknown) {
  const v = Math.min(MAX, Math.max(MIN, Number(n) || 1));
  scale = v;
  try {
    localStorage.setItem(STORE_KEY, String(v));
  } catch {
    // ignore
  }
  return v;
}

// True while Shift is held — momentary slow-motion for the next gesture.
export function shiftSlow() {
  return shiftHeld;
}

// The one call effects make: base duration → scaled by the global multiplier
// and (if Shift is down right now) the slow-motion factor.
export function animDuration(baseMs: number) {
  return baseMs * scale * (shiftHeld ? SHIFT_FACTOR : 1);
}

if (typeof window !== "undefined") {
  load();
  // Track Shift live so an effect can read shiftSlow() at the instant it starts
  // — works whether the gesture was a click (Shift held on the mouse) or a key.
  window.addEventListener("keydown", (e) => {
    if (e.key === "Shift") shiftHeld = true;
  });
  window.addEventListener("keyup", (e) => {
    if (e.key === "Shift") shiftHeld = false;
  });
  // Releasing focus (blur) can swallow the keyup — clear to avoid a stuck slow.
  window.addEventListener("blur", () => {
    shiftHeld = false;
  });
  (window as typeof window & { cbAnim?: unknown }).cbAnim = {
    get: animScale,
    set: setAnimScale,
    SHIFT_FACTOR,
  };
}
