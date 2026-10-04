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

export function windowDragPosition(
  frame: WindowFrameRect,
  dx: number,
  dy: number,
  snap: boolean,
  clamp: WindowFramePositionClamp | null,
): { left: number; top: number } {
  const left = frame.left + (snap ? snapWithElastic(dx, 10).eased : dx);
  const top = frame.top + (snap ? snapWithElastic(dy, 10).eased : dy);
  return clamp?.(left, top) ?? { left, top };
}
