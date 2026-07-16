// qemu-disk-watchdog.js — pure host-side stall detector for the QEMU lazy-disk
// fetch bridge. The QEMU worker brackets every blocking part fetch with
// "disk-fetch" trace events (start → ok/error) and heartbeats each frame; this
// tracker folds that stream into a single verdict: is the guest wedged on a
// part that never came back, and which URL?
//
// Why this exists (the Step 0 lesson): the first watchdog keyed on heartbeat
// ARRIVAL, i.e. the worker's top-level pump thread. But a stalled part fetch
// parks the nested QEMU pthread (the main loop) while the pump thread keeps
// heartbeating — so that watchdog never tripped on the exact freeze it was
// built for. The reliable signal is a disk fetch that STARTED and never
// finished: `pending` set on start/retry, cleared on ok/error. If it stays
// outstanding past `stallMs`, the part is stuck and we name its URL.
//
// Pure (no Worker / SharedArrayBuffer / DOM) so it's bun-testable and loads
// clean headless; `now` is injected (never Date.now() directly) so tests drive
// the clock. qemu.js wires the real timers/messages to it.

/** @typedef {{ phase: "start"|"retry"|"ok"|"error", url: string, at: number }} DiskFetchEvent */
/** @typedef {{ url: string, ageMs: number }} StallInfo */

/**
 * @param {{ stallMs: number }} opts
 *   stallMs — how long an outstanding fetch may run before it's called stuck.
 *   Set ABOVE the per-fetch timeout so a merely-slow part (which resolves or
 *   aborts within the timeout) never trips it — only a fetch that outlives even
 *   its own abort (a dead/hung fetch worker) does.
 */
export function createDiskWatchdog({ stallMs }) {
  /** @type {{ url: string, at: number } | null} */
  let pending = null;
  let stalled = false;

  return {
    /** Feed a disk-fetch trace event. start/retry opens an outstanding fetch;
     *  ok/error closes it. @param {DiskFetchEvent} ev */
    onDiskFetch(ev) {
      if (ev.phase === "start" || ev.phase === "retry") {
        pending = { url: ev.url, at: ev.at };
      } else {
        // ok/error for the fetch we were tracking clears it. (A stray close
        // with nothing pending is a no-op.)
        pending = null;
      }
    },

    /** Poll at wall-clock `now`. Returns a StallInfo the FIRST time a stuck
     *  fetch is detected (latched until recover()), else null.
     *  @param {number} now @returns {StallInfo | null} */
    poll(now) {
      if (stalled || !pending) return null;
      const ageMs = now - pending.at;
      if (ageMs < stallMs) return null;
      stalled = true;
      return { url: pending.url, ageMs };
    },

    /** Call when the guest resumes making progress (a fetch completed, frames
     *  advancing again). Clears the latch so a later stall can fire afresh.
     *  @returns {boolean} true if it was stalled (i.e. this is a real recovery) */
    recover() {
      if (!stalled) return false;
      stalled = false;
      return true;
    },

    isStalled() {
      return stalled;
    },
    /** The outstanding fetch's URL, or null — for a status line even before the
     *  stall threshold trips. */
    pendingUrl() {
      return pending?.url ?? null;
    },
  };
}
