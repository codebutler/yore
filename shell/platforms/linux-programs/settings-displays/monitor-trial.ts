// A change of a monitor is tried first: one that leaves the user with no
// picture must undo itself.

import {
  changeMonitor,
  isMonitorTrial,
  monitorChoices,
  monitors,
  onMonitorTrialChange,
  setMonitorChoices,
  setMonitorTrial,
  type MonitorChange,
} from "../../../../sdk/system/monitors.ts";

/** How long the user has to say that they can see it. */
export const TRIAL_MS = 15_000;

/** Makes a change, and puts back what was there unless it is kept. Only one is
 *  tried at a time: a second replaces the question, not what it returns to. */
export function monitorTrial(ask: (signal: AbortSignal) => Promise<boolean>, trialMs = TRIAL_MS) {
  let trial: { readonly before: ReturnType<typeof monitorChoices>; stop: AbortController } | null =
    null;
  return async (name: string, change: MonitorChange): Promise<void> => {
    const chosen = monitorChoices();
    const before = trial?.before ?? chosen;
    const stop = new AbortController();
    trial?.stop.abort();
    const mine = (trial = { before, stop });
    // The desktop ends it should this program not live to.
    setMonitorTrial(before);
    setMonitorChoices(changeMonitor(monitors(), chosen, name, change));
    const timer = setTimeout(() => {
      stop.abort();
    }, trialMs);
    // The desktop goes back on it itself when its keys for the scale are
    // pressed, or when this took too long.
    const unhear = onMonitorTrialChange(() => {
      if (trial !== mine || isMonitorTrial()) return;
      trial = null;
      stop.abort();
    });
    const over = new Promise<boolean>((resolve) => {
      stop.signal.addEventListener("abort", () => {
        resolve(false);
      });
    });
    let kept = false;
    try {
      kept = await Promise.race([ask(stop.signal), over]);
    } finally {
      clearTimeout(timer);
      unhear();
      if (trial === mine) {
        trial = null;
        if (!kept) setMonitorChoices(before);
        setMonitorTrial(null);
      }
    }
  };
}
