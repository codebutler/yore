// When the native desktop presents again a frame whose present found no
// drawable. An occluded window that is not hidden keeps a desktop with nothing
// new to draw retrying its last frame, and each attempt asks CAMetalLayer for a
// drawable that may block until it times out. Retrying every pump would ask
// 250 times a second, so consecutive skips back off: the first retry waits one
// pump, each next skip doubles the wait up to a cap, and a shown present
// resets it. Pure, so the policy is tested without a window.

export interface PresentRetryBackoff {
  /** Whether a retry may run at `now` (ms). */
  due(now: number): boolean;
  /** A present at `now` (ms) found no drawable. */
  skipped(now: number): void;
  /** A present was shown. */
  shown(): void;
  /** The current wait after the last skip, ms (0 after a shown present). */
  readonly delayMs: number;
}

export function createPresentRetryBackoff(options: {
  /** The first wait, ms: one pump interval. */
  readonly initialMs: number;
  /** The longest wait, ms. */
  readonly maxMs: number;
}): PresentRetryBackoff {
  const { initialMs, maxMs } = options;
  if (!(initialMs > 0) || !(maxMs >= initialMs)) throw new RangeError("Invalid retry backoff");
  let delay = 0;
  let dueAt = -Infinity;
  return {
    due: (now) => now >= dueAt,
    skipped(now) {
      delay = delay ? Math.min(delay * 2, maxMs) : initialMs;
      dueAt = now + delay;
    },
    shown() {
      delay = 0;
      dueAt = -Infinity;
    },
    get delayMs() {
      return delay;
    },
  };
}
