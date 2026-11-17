// The two classic Mac workers publish RGBA frames into shared memory. A
// sequence word brackets each write so the UI never presents a torn buffer.

/** Copy a complete new frame. The caller retains `lastSequence` until success. */
export function copyPublishedFrame(
  control: Int32Array,
  sequenceIndex: number,
  lastSequence: number,
  source: Uint8ClampedArray,
  destination: Uint8ClampedArray,
  byteLength: number,
): number | null {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > source.length)
    throw new Error("Guest framebuffer size exceeds its shared backing");
  if (byteLength > destination.length)
    throw new Error("Guest framebuffer size exceeds its staging buffer");
  const before = Atomics.load(control, sequenceIndex);
  if (before === lastSequence || (before & 1) !== 0) return null;
  destination.set(source.subarray(0, byteLength));
  return Atomics.load(control, sequenceIndex) === before ? before : null;
}

/** The browser uses display callbacks; Bun has timers but no global rAF. */
export function scheduleFramePoll(callback: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(callback);
    return () => {
      cancelAnimationFrame(id);
    };
  }
  const timer = setTimeout(callback, 16);
  return () => {
    clearTimeout(timer);
  };
}
