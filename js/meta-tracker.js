// Meta-key (Cmd / Windows) tap detector.
//
// Why a dedicated module: chord detection only works if our listener
// sees EVERY keydown — including ones that other app handlers consume.
// js/keyboard.js's broker listens on window-capture and calls
// stopImmediatePropagation() when a handler returns true, which would
// hide chord keys from us.
//
// The fix: register on window-capture HERE, at module load. main.js
// imports this module BEFORE ./keyboard.js so our listener registers
// first → fires first in capture phase → sees the event before the
// broker can stop further propagation.
//
// Track:
//   • metaDownAt    — when Meta was pressed
//   • lastNonMetaAt — timestamp of the most recent non-Meta key event
//                     (down OR up). Catches chord keys whose keydown
//                     was swallowed by macOS but whose keyup arrives
//                     after app-switch return.
//   • blurAt        — last blur / visibility-hidden timestamp.
//
// On Meta keyup we evaluate the guards, then DEFER firing by ~one
// frame so a blur (which on macOS arrives ~10ms after the Cmd keyup
// of a Cmd+Tab) gets a chance to land and cancel the tap.

const MAX_HOLD_MS = 500;
const DEFER_MS = 80;

const tapListeners = new Set();

export function onMetaTap(fn) {
  tapListeners.add(fn);
  return () => tapListeners.delete(fn);
}

let metaDownAt = 0;       // 0 = not currently held
let lastNonMetaAt = 0;
let blurAt = 0;

window.addEventListener('keydown', (e) => {
  if (e.key === 'Meta') {
    if (metaDownAt === 0) metaDownAt = performance.now();
    return;
  }
  lastNonMetaAt = performance.now();
}, true);

window.addEventListener('keyup', (e) => {
  if (e.key !== 'Meta') {
    lastNonMetaAt = performance.now();
    return;
  }
  const downAt = metaDownAt;
  metaDownAt = 0;
  if (downAt === 0) return;
  const upAt = performance.now();
  if (upAt - downAt > MAX_HOLD_MS) return;
  if (lastNonMetaAt > downAt) return;
  if (blurAt > downAt) return;
  if (e.altKey || e.ctrlKey || e.shiftKey) return;
  const t = document.activeElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  // Defer briefly to catch a late blur (Cmd+Tab on macOS dispatches
  // the Cmd keyup BEFORE the blur — by ~10ms).
  setTimeout(() => {
    if (blurAt >= upAt - 5) return;
    if (lastNonMetaAt >= upAt - 5) return;
    for (const fn of tapListeners) {
      try { fn(); } catch (err) { console.error('[meta-tracker] listener threw:', err); }
    }
  }, DEFER_MS);
}, true);

window.addEventListener('blur', () => { blurAt = performance.now(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) blurAt = performance.now();
});
