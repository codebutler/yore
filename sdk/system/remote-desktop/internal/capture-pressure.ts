/** Keep the remote desktop responsive when capture/readback is costly. The
 * frame ACK already bounds queue depth; this only chooses physical resolution
 * and the remaining gap to a 15 fps target. Logical input geometry is fixed. */
export type CaptureScale = 1 | 0.75 | 0.5;

export interface CapturePressure {
  readonly scale: CaptureScale;
  readonly slowFrames: number;
  readonly fastFrames: number;
  readonly lastChangeAt: number;
}

export function initialCapturePressure(): CapturePressure {
  return { scale: 1, slowFrames: 0, fastFrames: 0, lastChangeAt: 0 };
}

export function nextCapturePressure(
  previous: CapturePressure,
  processingMs: number,
  now: number,
  scalable: boolean,
): CapturePressure {
  if (!scalable) return initialCapturePressure();
  const slowFrames = processingMs > 75 ? previous.slowFrames + 1 : 0;
  const fastFrames = processingMs < 45 ? previous.fastFrames + 1 : 0;
  if (slowFrames >= 3 && (!previous.lastChangeAt || now - previous.lastChangeAt >= 3000))
    return {
      scale: previous.scale === 1 ? 0.75 : 0.5,
      slowFrames: 0,
      fastFrames: 0,
      lastChangeAt: now,
    };
  if (fastFrames >= 30 && now - previous.lastChangeAt >= 10_000)
    return {
      scale: previous.scale === 0.5 ? 0.75 : 1,
      slowFrames: 0,
      fastFrames: 0,
      lastChangeAt: now,
    };
  return { ...previous, slowFrames, fastFrames };
}

/** Delay before the next capture so captures start at most 15 times a second, given the time since the last one started. */
export function framePacingDelay(sinceFrameStartMs: number): number {
  return Math.max(0, Math.round(1000 / 15 - sinceFrameStartMs));
}
