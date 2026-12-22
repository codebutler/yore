// The guest's speed, for localStorage["yore.berrrywine.perfDebug"]="1"
// (settings.ts winePerfDebug). The engine's run loop reports each slice to
// the page-wide `WinePerf` object its own performance overlay installs
// (host.js: `perf.countBlocks(blocks)`, `perf.markThrottled(hitDeadline)`);
// this is a counter in that shape that reports guest blocks per second
// instead of drawing an overlay. The other calls it makes are accepted and
// ignored.

export interface WinePerfCounter {
  readonly enabled: true;
  countBlocks(blocks: number): void;
  markThrottled(hitDeadline: boolean): void;
  stepBegin(): void;
  stepEnd(): void;
  mark(): void;
  frameUpload(): void;
  guestFrame(): void;
  pacedFrame(): void;
  logicalFrameCount(): void;
  setLogicalFrameMetric(): void;
  /** The line for the time since the last report, which starts the next. */
  report(): string;
}

export function createWinePerfCounter(now: () => number): WinePerfCounter {
  let since = now();
  let blocks = 0;
  let slices = 0;
  let throttled = 0;
  let frames = 0;
  const ignore = () => {};
  return {
    enabled: true,
    countBlocks(n) {
      blocks += Math.max(0, n);
    },
    markThrottled(hit) {
      slices++;
      if (hit) throttled++;
    },
    guestFrame() {
      frames++;
    },
    stepBegin: ignore,
    stepEnd: ignore,
    mark: ignore,
    frameUpload: ignore,
    pacedFrame: ignore,
    logicalFrameCount: ignore,
    setLogicalFrameMetric: ignore,
    report() {
      const at = now();
      const seconds = Math.max(1e-3, (at - since) / 1000);
      const line =
        `[wine-perf] ${Math.round(blocks / seconds).toLocaleString("en-US")} blocks/s, ` +
        `${String(slices)} slices (${String(slices ? Math.round((100 * throttled) / slices) : 0)}% hit the deadline), ` +
        `${(frames / seconds).toFixed(1)} guest frames/s over ${seconds.toFixed(1)} s`;
      since = at;
      blocks = slices = throttled = frames = 0;
      return line;
    },
  };
}
