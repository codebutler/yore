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

/** Which way each axis of a frame resize pulls: +1 the right or bottom
 *  edge, -1 the left or top, 0 not that axis. The grip pulls both +1. */
export interface WindowResizeEdge {
  readonly x: -1 | 0 | 1;
  readonly y: -1 | 0 | 1;
}

/** The grip's edge: the bottom-right corner. */
export const WINDOW_RESIZE_GRIP: WindowResizeEdge = Object.freeze({ x: 1, y: 1 });

/** How far into a frame its resizing edges reach, in points. */
export const WINDOW_RESIZE_EDGE_BAND = 4;

/** The edge or corner of `frame` a point in its outer band pulls, or null
 *  for a point inside the band or outside the frame. A frame that resizes
 *  only vertically has no left or right edge. */
export function frameEdgeAt(
  frame: WindowFrameRect,
  x: number,
  y: number,
  verticalOnly: boolean,
): WindowResizeEdge | null {
  const right = frame.left + frame.width;
  const bottom = frame.top + frame.height;
  if (x < frame.left || y < frame.top || x >= right || y >= bottom) return null;
  const band = WINDOW_RESIZE_EDGE_BAND;
  const ex = verticalOnly ? 0 : x < frame.left + band ? -1 : x >= right - band ? 1 : 0;
  const ey = y < frame.top + band ? -1 : y >= bottom - band ? 1 : 0;
  return ex === 0 && ey === 0 ? null : { x: ex, y: ey };
}

/** One resize policy for DOM and retained frames, in logical pixels. A left
 *  or top `edge` moves that side, so the frame's opposite side stays put
 *  (`left`/`top` are then given), the limits holding as at the grip. */
export function windowResizeGeometry(
  frame: WindowFrameRect,
  metrics: WindowResizeMetrics,
  deltaX: number,
  deltaY: number,
  verticalOnly: boolean,
  snap: boolean,
  edge: WindowResizeEdge = WINDOW_RESIZE_GRIP,
): { width: number; height: number; left?: number; top?: number } {
  const ex = verticalOnly ? 0 : edge.x;
  const dx = ex === 0 ? 0 : (snap ? snapWithElastic(deltaX, 10).eased : deltaX) * ex;
  const dy = edge.y === 0 ? 0 : (snap ? snapWithElastic(deltaY, 10).eased : deltaY) * edge.y;
  const width = Math.min(metrics.maxWidth, Math.max(metrics.minWidth, frame.width + dx));
  const height =
    metrics.aspect && ex !== 0
      ? Math.round((width - metrics.aspect.chromeWidth) * metrics.aspect.ratio) +
        metrics.aspect.chromeHeight
      : edge.y === 0
        ? frame.height
        : Math.min(metrics.maxHeight, Math.max(metrics.minHeight, frame.height + dy));
  return {
    width,
    height,
    ...(ex < 0 ? { left: frame.left + frame.width - width } : {}),
    ...(edge.y < 0 ? { top: frame.top + frame.height - height } : {}),
  };
}
