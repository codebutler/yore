// Browser scheduling capabilities.

export type Dispose = () => void;

/** Schedule one callback for the next painted frame. */
export function scheduleFrame(cb: (time: number) => void): Dispose {
  if (typeof requestAnimationFrame === "undefined") {
    const id = setTimeout(() => cb(Date.now()), 16);
    return () => clearTimeout(id);
  }
  const id = requestAnimationFrame(cb);
  return () => cancelAnimationFrame(id);
}

export function scheduleIdle(cb: () => void, timeout = 500): void {
  if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(cb, { timeout });
  } else {
    setTimeout(cb, 0);
  }
}
