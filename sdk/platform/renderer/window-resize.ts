import type { WindowFrameRect } from "./window-frame-contract.ts";
import { snapWithElastic } from "./window-frame-math.ts";

/** Measured by the renderer at acquisition, shared for the whole gesture. */
export interface WindowResizeMetrics {
  readonly minWidth: number;
  readonly minHeight: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly aspect: {
    readonly ratio: number;
    readonly chromeWidth: number;
    readonly chromeHeight: number;
  } | null;
}

/** One resize policy for DOM and retained frames, in logical pixels. */
export function windowResizeGeometry(
  frame: WindowFrameRect,
  metrics: WindowResizeMetrics,
  deltaX: number,
  deltaY: number,
  verticalOnly: boolean,
  snap: boolean,
): { width: number; height: number } {
  const dx = verticalOnly ? 0 : snap ? snapWithElastic(deltaX, 10).eased : deltaX;
  const dy = snap ? snapWithElastic(deltaY, 10).eased : deltaY;
  const width = Math.min(metrics.maxWidth, Math.max(metrics.minWidth, frame.width + dx));
  const height = metrics.aspect
    ? Math.round((width - metrics.aspect.chromeWidth) * metrics.aspect.ratio) +
      metrics.aspect.chromeHeight
    : Math.min(metrics.maxHeight, Math.max(metrics.minHeight, frame.height + dy));
  return { width, height };
}
