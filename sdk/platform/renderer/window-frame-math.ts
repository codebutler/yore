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
 *  it directly) on most frames of a drag. The settled position is the hard
 *  snap's, which is whole pixels anyway. */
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
  const placed = clamp?.(left, top) ?? { left, top };
  return { left: toDevicePixel(placed.left, scale), top: toDevicePixel(placed.top, scale) };
}
