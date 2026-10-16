import type { WindowContentSizeLimits, WindowFrameRect } from "./window-frame-contract.ts";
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

/** Folds a window's content-size limits into its frame limits: the frame
 *  adds its own chrome on top. Shared by every renderer's resize grip. */
export function withContentSizeLimits(
  metrics: WindowResizeMetrics,
  limits: WindowContentSizeLimits | null | undefined,
  chromeWidth: number,
  chromeHeight: number,
): WindowResizeMetrics {
  if (!limits) return metrics;
  return {
    ...metrics,
    minWidth:
      limits.minWidth > 0
        ? Math.max(metrics.minWidth, limits.minWidth + chromeWidth)
        : metrics.minWidth,
    minHeight:
      limits.minHeight > 0
        ? Math.max(metrics.minHeight, limits.minHeight + chromeHeight)
        : metrics.minHeight,
    maxWidth: limits.maxWidth > 0 ? limits.maxWidth + chromeWidth : metrics.maxWidth,
    maxHeight: limits.maxHeight > 0 ? limits.maxHeight + chromeHeight : metrics.maxHeight,
  };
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
