import type { WindowFramePositionClamp, WindowFrameRect } from "./window-frame-contract.ts";

/** Round a frame coordinate to the nearest desktop grid cell. */
export function snapToCell(value: number, cell: number): number {
  return Math.round(value / cell) * cell;
}

/** Quadratic sub-cell easing used while a frame gesture is in flight. */
export function snapWithElastic(
  raw: number,
  cell: number,
): {
  readonly snapped: number;
  readonly offset: number;
  readonly eased: number;
} {
  const snapped = snapToCell(raw, cell);
  const half = cell / 2;
  const distance = Math.max(-half, Math.min(half, raw - snapped));
  const offset = (distance * Math.abs(distance)) / half;
  return { snapped, offset, eased: snapped + offset };
}

/** Shared titlebar click/drag threshold and elastic grid policy. */
export const WINDOW_DRAG_START_DISTANCE = 4;
export function windowDragStarted(deltaX: number, deltaY: number): boolean {
  return Math.hypot(deltaX, deltaY) >= WINDOW_DRAG_START_DISTANCE;
}

/** Round a desktop coordinate to the nearest whole device pixel. */
export function toDevicePixel(value: number, scale: number): number {
  return Math.round(value * scale) / scale;
}

/** Where a dragged frame goes: the pointer delta, eased toward the desktop's
 *  10px grid when snapping, clamped, and placed on whole device pixels.
 *
 *  The device-pixel step is window-system policy, like the cell grid: the
 *  elastic offset is quadratic (0.2, 0.8, 1.8, 3.2px short of a cell) and a
 *  trackpad's pointer moves in fractions of a pixel, so without it every
 *  drag step moved the window by a fraction of a device pixel. A renderer
 *  that keeps a window raster can only reuse it at the same device-pixel
 *  phase; a fractional step forced it to record the window again (or paint
 *  it directly) on most frames of a drag. The step stays inside the clamp:
 *  where rounding to the nearest device pixel would leave it, the window
 *  stops at the last device pixel inside (`placeOnGrid`). The settled
 *  position is `windowDragSettlePosition`'s. */
export function windowDragPosition(
  frame: WindowFrameRect,
  dx: number,
  dy: number,
  snap: boolean,
  clamp: WindowFramePositionClamp | null,
  scale: number,
): { left: number; top: number } {
  const left = frame.left + (snap ? snapWithElastic(dx, 10).eased : dx);
  const top = frame.top + (snap ? snapWithElastic(dy, 10).eased : dy);
  return placeOnGrid(left, top, clamp, scale);
}

/** Where a dragged frame settles when the drag ends: the hard snap's cell
 *  with `snap`, otherwise whole CSS px inside the clamp. Each drag step sits
 *  on the device-pixel grid (`windowDragPosition`), which at a fractional
 *  scale is a fraction of a CSS px (101.333 at 1.5): that is not a position
 *  to persist. Moving to whole CSS px costs the window one record after the
 *  drag. The snapped cell ignores the clamp, as the snap always has. */
export function windowDragSettlePosition(
  frame: WindowFrameRect,
  snap: boolean,
  clamp: WindowFramePositionClamp | null,
): { left: number; top: number } {
  if (snap) return { left: snapToCell(frame.left, 10), top: snapToCell(frame.top, 10) };
  return placeOnGrid(frame.left, frame.top, clamp, 1);
}

/** How a frame drag ended: released (a pointer up, a remote up, a mouse
 *  move with no button held, a lost capture), or cancelled. */
export type WindowDragEnd = "release" | "cancel";

/** Where a dragged frame settles when its drag ends, for every renderer and
 *  every input route: the hard snap's cell only when the drag was released
 *  with snapping on (`snapOn`, the window's snap source), otherwise whole
 *  CSS px inside the clamp (`windowDragSettlePosition`). */
export function windowDragEndPosition(
  frame: WindowFrameRect,
  end: WindowDragEnd,
  snapOn: boolean,
  clamp: WindowFramePositionClamp | null,
): { left: number; top: number } {
  return windowDragSettlePosition(frame, end === "release" && snapOn, clamp);
}

/** A position clamped and placed on a grid of `1 / scale` CSS px: the
 *  nearest grid line, or, where that would leave the clamp's answer, the
 *  last one inside it (toward the clamp's interior). */
function placeOnGrid(
  left: number,
  top: number,
  clamp: WindowFramePositionClamp | null,
  scale: number,
): { left: number; top: number } {
  const placed = clamp?.(left, top) ?? { left, top };
  let x = toDevicePixel(placed.left, scale),
    y = toDevicePixel(placed.top, scale);
  if (clamp) {
    const back = clamp(x, y);
    const inward = (rounded: number, value: number) =>
      (rounded > value ? Math.floor(value * scale) : Math.ceil(value * scale)) / scale;
    if (back.left !== x) x = inward(x, placed.left);
    if (back.top !== y) y = inward(y, placed.top);
  }
  return { left: x, top: y };
}
