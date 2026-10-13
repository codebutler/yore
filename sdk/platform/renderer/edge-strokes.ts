import type { BorderState, PaintState, Rect } from "./types.ts";

/** Independent square-ended strokes, centered on the four box edges.
 * Corners overlap, just as two crossing line segments do. */
export function edgeStrokeRects(
  rect: Rect,
  edges: NonNullable<PaintState["edgeStrokes"]>,
): { rect: Rect; stroke: BorderState }[] {
  const result: { rect: Rect; stroke: BorderState }[] = [];
  for (const side of ["top", "right", "bottom", "left"] as const) {
    const stroke = edges[side];
    if (!stroke || stroke.width <= 0) continue;
    const half = stroke.width / 2;
    const horizontal = side === "top" || side === "bottom";
    const start = (horizontal ? rect.left : rect.top) - half;
    const end = (horizontal ? rect.right : rect.bottom) + half;
    const cross = rect[side] - half;
    const dash =
      stroke.pattern === "solid"
        ? end - start
        : stroke.width * (stroke.pattern === "dotted" ? 1 : 3);
    const gap = stroke.width * (stroke.pattern === "dotted" ? 1 : 2);
    for (let at = start; at < end; at += dash + gap) {
      const stop = Math.min(end, at + dash);
      const left = horizontal ? at : cross,
        top = horizontal ? cross : at;
      const width = horizontal ? stop - at : stroke.width,
        height = horizontal ? stroke.width : stop - at;
      result.push({
        rect: { left, top, right: left + width, bottom: top + height, width, height },
        stroke,
      });
    }
  }
  return result;
}
