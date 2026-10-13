// Browser scheduling capabilities.

export function scheduleIdle(cb: () => void, timeout = 500): void {
  if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(cb, { timeout });
  } else {
    setTimeout(cb, 0);
  }
}
