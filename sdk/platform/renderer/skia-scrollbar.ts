import type { Rect } from "./types.ts";

export interface SkiaScrollbarMetrics {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly scrollLeft: number;
  readonly scrollTop: number;
}

export interface SkiaScrollbarAxis {
  readonly track: Rect;
  readonly start: Rect;
  readonly end: Rect;
  readonly thumb: Rect;
}

export interface SkiaScrollbarGeometry {
  readonly vertical: SkiaScrollbarAxis | null;
  readonly horizontal: SkiaScrollbarAxis | null;
  readonly corner: Rect | null;
}

export interface SkiaScrollbarHover {
  readonly axis: "vertical" | "horizontal";
  readonly part: "start" | "end" | "thumb";
}

/** Identify only the chrome that has a DOM hover wash. */
export function skiaScrollbarHover(
  geometry: SkiaScrollbarGeometry,
  point: { readonly x: number; readonly y: number },
): SkiaScrollbarHover | null {
  const contains = (rect: Rect) =>
    point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom;
  for (const axis of ["vertical", "horizontal"] as const) {
    const bar = geometry[axis];
    if (!bar) continue;
    for (const part of ["thumb", "start", "end"] as const)
      if (contains(bar[part])) return { axis, part };
  }
  return null;
}

function rect(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/** Classic scrollbar chrome sits inside the padding box, above scrolled content. */
export function skiaScrollbarGeometry(
  metrics: SkiaScrollbarMetrics,
  overflowX: "visible" | "hidden" | "auto" | "scroll",
  overflowY: "visible" | "hidden" | "auto" | "scroll",
  size: number,
): SkiaScrollbarGeometry {
  const verticalVisible =
    overflowY === "scroll" || (overflowY === "auto" && metrics.scrollHeight > metrics.height + 0.5);
  const horizontalVisible =
    overflowX === "scroll" || (overflowX === "auto" && metrics.scrollWidth > metrics.width + 0.5);
  // Below two buttons and a thumb there is no useful control to paint.
  const vertical = verticalVisible && metrics.width >= size && metrics.height >= size * 3;
  const horizontal = horizontalVisible && metrics.height >= size && metrics.width >= size * 3;
  const right = metrics.left + metrics.width;
  const bottom = metrics.top + metrics.height;
  const corner = vertical && horizontal ? rect(right - size, bottom - size, right, bottom) : null;
  const axis = (
    track: Rect,
    offset: number,
    viewport: number,
    extent: number,
    upright: boolean,
  ) => {
    const length = upright ? track.height : track.width;
    const button = Math.min(size, length / 2);
    const start = upright
      ? rect(track.left, track.top, track.right, track.top + button)
      : rect(track.left, track.top, track.left + button, track.bottom);
    const end = upright
      ? rect(track.left, track.bottom - button, track.right, track.bottom)
      : rect(track.right - button, track.top, track.right, track.bottom);
    const travel = Math.max(0, length - button * 2);
    const thumbLength = Math.min(travel, Math.max(size, (travel * viewport) / Math.max(extent, 1)));
    const position =
      button +
      (travel - thumbLength) * Math.max(0, Math.min(1, offset / Math.max(1, extent - viewport)));
    const thumb = upright
      ? rect(track.left, track.top + position, track.right, track.top + position + thumbLength)
      : rect(track.left + position, track.top, track.left + position + thumbLength, track.bottom);
    return { track, start, end, thumb };
  };
  return {
    vertical: vertical
      ? axis(
          rect(right - size, metrics.top, right, bottom - (horizontal ? size : 0)),
          metrics.scrollTop,
          metrics.height,
          metrics.scrollHeight,
          true,
        )
      : null,
    horizontal: horizontal
      ? axis(
          rect(metrics.left, bottom - size, right - (vertical ? size : 0), bottom),
          metrics.scrollLeft,
          metrics.width,
          metrics.scrollWidth,
          false,
        )
      : null,
    corner,
  };
}
