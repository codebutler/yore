// pc-os/session — system scalar signals exposed to privileged chrome
// compartments via the elevated module map.
//
// Provides visibility-state signals that chrome units use to pause work when
// the tab is hidden (the taskbar clock, animated wallpapers, screensavers).
// All payloads are scalars (bool / void) — no DOM object crosses the membrane.
//
// HOST REALM: host APIs are reached via `globalThis.*` (the pc-os/theme
// pattern) so the DOM-ban lint stays clean on this shared surface file. The
// underlying document.visibilityState read is host-side; only the derived bool
// is handed to the compartment.
//
// INERT CONTRACT — everything that crosses the membrane is plain data / void:
//   isHidden(): boolean                    — true when tab is not visible
//   onVisibilityChange(cb): () => void     — fires with bool on each change;
//                                            returns a cancel function (void)
//
// Usage (chrome compartment via require("pc-os/session")):
//   const { isHidden, onVisibilityChange } = require("pc-os/session");
//
//   // Pause tick while tab is hidden (the v1 clock.tsx pattern, de-DOM'd):
//   const cancel = onVisibilityChange((hidden) => {
//     if (hidden) stopTick(); else startTick();
//   });
//   // ...on teardown:
//   cancel();
//
// The facade is intentionally minimal for this phase (the clock proof).
// Viewport, theme-change, screensaver-active, blur/focus signals live in the
// same module (per the blueprint §2.4) and will be added in later phases as
// the chrome units that need them are migrated.

// Host access pattern — same as pc-os/theme and pc-os/keyboard.
interface SessionHost {
  document?: { visibilityState: string; addEventListener(t: string, l: () => void): void; removeEventListener(t: string, l: () => void): void };
}
// oxlint-disable-next-line typescript/consistent-type-assertions
const host = globalThis as SessionHost;

// ── Public capability surface ─────────────────────────────────────────────────

/**
 * True when the browser tab is hidden (document.visibilityState !== "visible").
 * Chrome units use this to skip expensive work (interval ticks, animation
 * frames) when the user cannot see the output.
 */
export function isHidden(): boolean {
  return host.document?.visibilityState !== "visible";
}

/**
 * Subscribe to visibility changes. `cb` is called with `true` when the tab
 * becomes hidden and `false` when it becomes visible again. The returned
 * function cancels the subscription — call it on teardown.
 *
 * The callback receives only a plain boolean — no Event, no DOM reference.
 */
export function onVisibilityChange(cb: (hidden: boolean) => void): () => void {
  const handler = (): void => {
    try {
      cb(isHidden());
    } catch (err) {
      console.error("[pc-os/session] onVisibilityChange handler threw", err);
    }
  };
  host.document?.addEventListener("visibilitychange", handler);
  return (): void => {
    host.document?.removeEventListener("visibilitychange", handler);
  };
}
