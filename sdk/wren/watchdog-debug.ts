// Opt-in tracing for the Wren watchdog. Turn it on with
//   localStorage["yore.wren.watchdogDebug"] = "1"
// and every clock transition (a timed interpret sent and settled, a host call
// parked, the budget armed, stopped and fired) logs with a [wren-watchdog]
// prefix and a wall-clock time, and a worker VM stamps each result with when
// it started and finished running it. That tells a slow VM (the worker ran
// long) from a slow page (the result sat unread while the clock ran).
//
// Headless-safe: the flag is read lazily and a missing localStorage reads as
// off, so the watchdog stays importable under `bun test`.

import { readLocalStorage } from "../platform/storage.ts";

export function watchdogDebugEnabled(): boolean {
  return readLocalStorage("yore.wren.watchdogDebug") === "1";
}

/** Milliseconds on a clock the page and its workers share. */
export function wallMs(): number {
  return performance.timeOrigin + performance.now();
}

/** Log with the [wren-watchdog] prefix when the flag is set; otherwise a no-op. */
export function wdbg(...args: unknown[]): void {
  if (watchdogDebugEnabled()) console.log("[wren-watchdog]", wallMs().toFixed(1), ...args);
}
