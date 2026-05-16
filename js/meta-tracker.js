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

// Implementation:
//   Track the timestamp of the most recent NON-Meta key event of any
//   kind (down OR up) plus the timestamp of the Meta keydown. On Meta
//   keyup, open only if:
//     • Meta keydown happened (i.e. not a stray keyup), and
//     • no non-Meta key event happened between Meta keydown and Meta
//       keyup, and
//     • no blur/visibilitychange happened, and
//     • Meta was held < MAX_HOLD_MS (filters long holds).
//
// Doing both directions on keyup catches chord keys whose keydown was
// swallowed by macOS (Cmd+Tab) — when the Tab keyup arrives after
// app-switch return, it counts as "non-Meta activity during hold" and
// disqualifies the tap.

const MAX_HOLD_MS = 500;
let metaDownAt = 0;       // 0 = not currently held
let lastNonMetaAt = 0;
let blurAt = 0;

window.addEventListener('keydown', (e) => {
  if (e.key === 'Meta') {
    if (metaDownAt === 0) metaDownAt = performance.now();
    if (window.__metaDebug) console.log('[meta] keydown Meta', { metaDownAt });
    return;
  }
  lastNonMetaAt = performance.now();
  if (window.__metaDebug) console.log('[meta] keydown', e.key, { lastNonMetaAt });
}, true);

// Defer the fire decision by this many ms so a blur (which on macOS
// can arrive ~10ms after the Cmd keyup of a Cmd+Tab) gets a chance
// to land first and cancel the tap.
const DEFER_MS = 80;

window.addEventListener('keyup', (e) => {
  if (e.key !== 'Meta') {
    lastNonMetaAt = performance.now();
    if (window.__metaDebug) console.log('[meta] keyup', e.key, { lastNonMetaAt });
    return;
  }
  // Meta keyup: decide whether to fire.
  const downAt = metaDownAt;
  metaDownAt = 0;
  const upAt = performance.now();
  const reasons = [];
  if (downAt === 0) reasons.push('stray keyup');
  const elapsed = downAt ? upAt - downAt : 0;
  if (elapsed > MAX_HOLD_MS) reasons.push('held > ' + MAX_HOLD_MS + 'ms');
  if (lastNonMetaAt > downAt) reasons.push('non-Meta key during hold');
  if (blurAt > downAt) reasons.push('blur during hold');
  if (e.altKey || e.ctrlKey || e.shiftKey) reasons.push('modifier');
  const t = document.activeElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) reasons.push('input focused');
  if (reasons.length) {
    if (window.__metaDebug) console.log('[meta] keyup Meta BLOCKED:', reasons.join(', '), { downAt, elapsed, lastNonMetaAt, blurAt });
    return;
  }
  // Defer the fire. If blur (or anything else disqualifying) lands in
  // the next DEFER_MS, the late-arriving signal will be > upAt and we
  // bail.
  setTimeout(() => {
    if (blurAt >= upAt - 5) {
      if (window.__metaDebug) console.log('[meta] deferred FIRE blocked: blur arrived late', { upAt, blurAt });
      return;
    }
    if (lastNonMetaAt >= upAt - 5) {
      if (window.__metaDebug) console.log('[meta] deferred FIRE blocked: non-Meta key arrived late', { upAt, lastNonMetaAt });
      return;
    }
    if (window.__metaDebug) console.log('[meta] FIRE (deferred)', { upAt, elapsed });
    for (const fn of tapListeners) {
      try { fn(); } catch (err) { console.error('[meta-tracker] listener threw:', err); }
    }
  }, DEFER_MS);
}, true);

window.addEventListener('blur', () => {
  blurAt = performance.now();
  if (window.__metaDebug) console.log('[meta] blur', { blurAt });
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    blurAt = performance.now();
    if (window.__metaDebug) console.log('[meta] visibility hidden', { blurAt });
  }
});
