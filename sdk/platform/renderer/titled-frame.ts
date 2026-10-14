import type { Rect } from "./types.ts";

/** The five filled edges of a titled frame. A hidden/empty title gives an
 * ordinary rectangle. Both renderers use the child's measured bounds. */
export function titledFrameEdges(frame: Rect, title: Rect | null, width: number): Rect[] {
  const top = title
    ? Math.max(frame.top, Math.min(frame.bottom, title.top + title.height / 2))
    : frame.top;
  const leftEnd = title ? Math.max(frame.left, Math.min(frame.right, title.left)) : frame.right;
  const rightStart = title
    ? Math.max(leftEnd, Math.min(frame.right, Math.floor(title.right)))
    : frame.right;
  const box = (left: number, top: number, right: number, bottom: number): Rect => ({
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  });
  return [
    box(frame.left, top, leftEnd, Math.min(frame.bottom, top + width)),
    box(rightStart, top, frame.right, Math.min(frame.bottom, top + width)),
    box(frame.left, top + width, Math.min(frame.right, frame.left + width), frame.bottom),
    box(Math.max(frame.left, frame.right - width), top + width, frame.right, frame.bottom),
    box(
      frame.left + width,
      Math.max(top + width, frame.bottom - width),
      frame.right - width,
      frame.bottom,
    ),
  ].filter((edge) => edge.width > 0 && edge.height > 0);
}
