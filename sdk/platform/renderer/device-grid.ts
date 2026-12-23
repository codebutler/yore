import type { BorderState, PaintState, Rect } from "./types.ts";

/** The screen's own pixels under a canvas whose scale is not whole. At 150 % a
 *  line one pixel thick covers one of them or two, by where it stands, so the
 *  sides of one box differ. On this grid every line of a width is as thick as
 *  every other: the whole pixels that fit in it, one at least, as a browser
 *  draws a border. A box's edges go to the nearest pixel. */
export interface DeviceGrid {
  /** A rectangle with its edges on the grid; one no thicker than a pixel is a
   *  line, which begins where the rectangle does. */
  rect(rect: Rect): Rect;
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
  const side = (from: number, to: number, at: number): [number, number] => {
    const near = (value: number) => (Math.round(value * scale + at + NEAR) - at) / scale;
    const start = near(from);
    return [start, to - from <= 1 + NEAR ? start + thick(to - from) : near(to)];
  };
  return {
    line: thick,
    rect(rect) {
      const [left, right] = side(rect.left, rect.right, x);
      const [top, bottom] = side(rect.top, rect.bottom, y);
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    },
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
