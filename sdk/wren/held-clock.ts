// A watchdog clock a test holds (WrenWatchdogOptions.timers). The budget runs
// out only when the test calls expire(), never because a loaded runner was
// slow, and every arm and stop is logged in `events` so a test asserts the
// watchdog's accounting instead of racing wall time. A budget measures wall
// time: on a starved CI runner a worker started a 2 ms interpret 615 ms after
// it was sent (docs/wren-watchdog.md § Tracing).

import type { WatchdogTimers } from "./watchdog.ts";

export type HeldClock = {
  /** "clock armed" / "clock stopped", in order; a test may push its own. */
  events: string[];
  timers: WatchdogTimers;
  /** The armed budget's length, or null when none is armed. */
  armedMs(): number | null;
  /** The armed budget runs out now. Throws when none is armed. */
  expire(): void;
};

export function heldClock(): HeldClock {
  const events: string[] = [];
  let armed: { fn: () => void; ms: number } | null = null;
  return {
    events,
    timers: {
      setTimeout(fn, ms) {
        events.push("clock armed");
        armed = { fn, ms };
        return armed;
      },
      clearTimeout(handle) {
        events.push("clock stopped");
        if (handle === armed) armed = null;
      },
    },
    armedMs: () => armed?.ms ?? null,
    expire() {
      const due = armed;
      armed = null;
      if (!due) throw new Error("no budget is armed");
      due.fn();
    },
  };
}
