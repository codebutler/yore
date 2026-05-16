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
// Cancellation paths (so chords + app-switch don't open the menu):
//   • another key fires during the hold → chord, disarm
//   • the window blurs (Cmd+Tab on macOS swallows the Tab keydown
//     before the browser sees it, but blur fires when the app switcher
//     takes focus) → disarm
//   • the page goes hidden                                → disarm
//   • Meta is held > 500 ms (chord, hold, or stuck modifier) → disarm

const tapListeners = new Set();

export function onMetaTap(fn) {
  tapListeners.add(fn);
  return () => tapListeners.delete(fn);
}

let armed = false;
let armedAt = 0;
const MAX_HOLD_MS = 500;

function disarm() { armed = false; }

window.addEventListener('keydown', (e) => {
  if (e.key === 'Meta') {
    if (armed) return;
    armed = true;
    armedAt = performance.now();
    return;
  }
  // Any other key while Meta is armed → chord, disarm.
  if (armed) armed = false;
}, true);

window.addEventListener('keyup', (e) => {
  if (e.key !== 'Meta') return;
  const wasArmed = armed;
  armed = false;
  if (!wasArmed) return;
  if (performance.now() - armedAt > MAX_HOLD_MS) return;
  if (e.altKey || e.ctrlKey || e.shiftKey) return;
  const t = document.activeElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  for (const fn of tapListeners) {
    try { fn(); } catch (err) { console.error('[meta-tracker] listener threw:', err); }
  }
}, true);

window.addEventListener('blur', disarm);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) disarm();
});
