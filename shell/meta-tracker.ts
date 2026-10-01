// Meta-key (Cmd / Windows) tap detector.
//
// Why a dedicated module: chord detection only works if our listener
// sees EVERY keydown — including ones that other app handlers consume.
// sdk/system/keyboard.js's broker listens on window-capture and calls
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

import { emit as busEmit, property as busProperty } from "../sdk/system/bus.ts";
import { isAppInputCaptured, onGlobalKeys, onWindowBlur } from "../sdk/platform/input.ts";
import { onVisibilityChange } from "../sdk/platform/lifecycle.ts";

const MAX_HOLD_MS = 500;
const DEFER_MS = 80;

export const TOPIC_META_TAP = "yore.meta.tap";

// Mirror of the screensaver-active flag (topic owned by
// screensaver-orchestrator.js). Referenced by string rather than importing
// the orchestrator: that module pulls in keyboard.js, and importing it here
// would register the broker's keydown listener BEFORE ours, breaking the
// load-order guarantee main.js relies on (see top of file).
const saverActive = busProperty("yore.screensaver.active", false);

let current: (() => void) | null = null;

/** Install the original capture observer explicitly, before host key routing. */
export function installMetaTracker(): () => void {
  if (current) return current;
  let disposed = false;
  const pending = new Set<ReturnType<typeof setTimeout>>();
  let metaDownAt = 0; // 0 = not currently held
  let lastNonMetaAt = 0;
  let blurAt = 0;
  let suppressTap = false; // saver / guest capture at Meta-down → no Start tap

  const stops: Array<() => void> = [];
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (current === dispose) current = null;
    for (const timer of pending) clearTimeout(timer);
    pending.clear();
    const errors: unknown[] = [];
    for (const stop of stops.splice(0).reverse()) {
      try {
        stop();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Meta tracker cleanup failed");
  };
  try {
    const stopKeys = onGlobalKeys((event) => {
      if (disposed) return;
      if (event.kind === "down") {
        if (event.key === "Meta") {
          if (metaDownAt === 0) {
            metaDownAt = performance.now();
            // If the saver/lock is up, this Meta press is the keystroke that
            // dismisses it — don't ALSO fire a Start-menu tap on keyup.
            // Same for a Machines (etc.) guest that already owns the keyboard:
            // the Win/Cmd key is for the guest, not the host Start menu.
            suppressTap = saverActive.get() || isAppInputCaptured();
          }
          return;
        }
        lastNonMetaAt = performance.now();
        return;
      }
      if (event.key !== "Meta") {
        lastNonMetaAt = performance.now();
        return;
      }
      const downAt = metaDownAt;
      const tapSuppressed = suppressTap;
      metaDownAt = 0;
      suppressTap = false;
      if (downAt === 0 || tapSuppressed) return;
      const upAt = performance.now();
      if (upAt - downAt > MAX_HOLD_MS) return;
      if (lastNonMetaAt > downAt || blurAt > downAt) return;
      if (event.alt || event.ctrl || event.shift || event.inText || isAppInputCaptured()) return;
      // Defer briefly to catch a late blur (Cmd+Tab on macOS dispatches
      // the Cmd keyup BEFORE the blur — by ~10ms).
      const timer = setTimeout(() => {
        pending.delete(timer);
        if (disposed) return;
        if (blurAt >= upAt - 5 || lastNonMetaAt >= upAt - 5) return;
        if (isAppInputCaptured()) return;
        busEmit(TOPIC_META_TAP);
      }, DEFER_MS);
      pending.add(timer);
    });

    stops.push(stopKeys);
    const stopBlur = onWindowBlur(() => {
      blurAt = performance.now();
    });
    stops.push(stopBlur);
    const stopVisibility = onVisibilityChange((hidden) => {
      if (hidden) blurAt = performance.now();
    });

    stops.push(stopVisibility);
    current = dispose;
    return dispose;
  } catch (error) {
    try {
      dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Meta tracker setup and rollback failed");
    }
    throw error;
  }
}
