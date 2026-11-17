import type {
  SkiaFrameProfiler,
  SkiaFrameSample,
} from "../../sdk/platform/renderer/skia-performance.ts";

/** Own a complete bounded stream. Report overflow/order failure at finish,
 * outside the renderer callback; never silently return a truncated score. */
export function collectFrames(profiler: SkiaFrameProfiler, capacity = 5000) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 5000)
    throw new Error("Frame capture capacity must be 1–5000");
  const frames: SkiaFrameSample[] = [];
  let error: Error | null = null;
  const unsubscribe = profiler.subscribe((frame) => {
    if (error) return;
    const previous = frames.at(-1);
    if (frames.length >= capacity) error = new Error("Frame capture exceeded its capacity");
    else if (
      !Number.isFinite(frame.start) ||
      (previous !== undefined && frame.start <= previous.start)
    )
      error = new Error("Frame capture timestamps are not strictly increasing");
    else frames.push(frame);
  });
  return {
    dispose: unsubscribe,
    finish() {
      unsubscribe();
      if (error) throw error;
      return frames;
    },
  };
}

let active: string | null = null;
/** Shared by the heartbeat and passive browser harnesses. */
export function claimBrowserCapture(kind: string): () => void {
  if (active !== null) throw new Error(`Browser capture already active: ${active}`);
  active = kind;
  let released = false;
  return () => {
    if (!released) active = null;
    released = true;
  };
}
