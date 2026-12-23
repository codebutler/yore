import type { BorderState, PaintState, Rect } from "./types.ts";

/** The screen's own pixels under a canvas whose scale is not whole. At 150 % a
 *  line one pixel thick covers one of them or two, by where it stands, so the
 *  sides of one box differ. On this grid every line of a width is as thick as
 *  every other: the whole pixels that fit in it, one at least, as a browser
 *  draws a border. A box's edges go to the nearest pixel, also those of one as
 *  thin as a line: the box beside it begins where it ends. */
export interface DeviceGrid {
  /** A rectangle with its edges on the grid. */
  rect(rect: Rect): Rect;
  /** A line drawn over what is there, by the rectangle it covers: it begins
   *  where that does. */
  stroke(rect: Rect): Rect;
  /** How thick a line of `width` is, in the canvas's own units. */
  line(width: number): number;
}

/** A float's error, in pixels of the screen. */
const NEAR = 1e-3;

/** `value`, `scale` screen pixels to a pixel, at the nearest pixel's edge. */
export const nearestPixel = (value: number, scale: number): number =>
  Number.isInteger(scale) ? value : Math.round(value * scale + NEAR) / scale;

/** The grid of `scale` screen pixels to a pixel, with the canvas's corner at
 *  `x`, `y` on the screen. */
export function deviceGrid(scale: number, x: number, y: number): DeviceGrid {
  const thick = (width: number) =>
    width > 0 ? Math.max(1, Math.floor(width * scale + NEAR)) / scale : 0;
  const near = (value: number, at: number) => (Math.round(value * scale + at + NEAR) - at) / scale;
  type Side = (from: number, to: number, at: number) => readonly [number, number];
  const edges: Side = (from, to, at) => {
    const start = near(from, at);
    // One thinner than a pixel is still seen.
    return [start, to > from ? Math.max(near(to, at), start + 1 / scale) : start];
  };
  const stroked: Side = (from, to, at) =>
    to - from <= 1 + NEAR
      ? [near(from, at), near(from, at) + thick(to - from)]
      : edges(from, to, at);
  const placed = (rect: Rect, side: Side): Rect => {
    const [left, right] = side(rect.left, rect.right, x);
    const [top, bottom] = side(rect.top, rect.bottom, y);
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  };
  return {
    line: thick,
    rect: (rect) => placed(rect, edges),
    stroke: (rect) => placed(rect, stroked),
  };
}

/** `style` with borders as thick as lines on `grid` are. */
export function bordersOnGrid(style: PaintState, grid: DeviceGrid): PaintState {
  const line = (border: BorderState | undefined) =>
    border && { ...border, width: grid.line(border.width) };
  return {
    ...style,
    border: line(style.border),
    borderTop: line(style.borderTop),
    borderRight: line(style.borderRight),
    borderBottom: line(style.borderBottom),
    borderLeft: line(style.borderLeft),
  };
}
