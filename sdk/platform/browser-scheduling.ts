import type { IdleSchedulerHost } from "./scheduling.ts";

export const browserIdleScheduler: IdleSchedulerHost = {
  scheduleIdle(callback, timeout) {
    if (typeof window.requestIdleCallback === "function")
      window.requestIdleCallback(callback, { timeout });
    else setTimeout(callback, 0);
  },
};
