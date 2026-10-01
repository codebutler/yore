// Semantic obstacle queries used by wallpaper toys. Browser geometry and
// window mutation are implemented by the platform renderer.
import {
  desktopObstacleRects,
  punchDesktopObstacle,
} from "../../../platform/renderer/dom/desktop-obstacles.ts";

const DEFAULT_SELECTORS = [".yore-window:not(.minimized)", "#yore-taskbar", ".yore-desktop-icon"];
export function getObstacleRects(selectors = DEFAULT_SELECTORS) {
  return desktopObstacleRects(selectors);
}
export function getObstacleCellSet(cellSize: number, selectors = DEFAULT_SELECTORS): Set<string> {
  const cells = new Set<string>();
  for (const rect of getObstacleRects(selectors)) {
    const left = Math.floor(rect.left / cellSize),
      right = Math.ceil(rect.right / cellSize);
    const top = Math.floor(rect.top / cellSize),
      bottom = Math.ceil(rect.bottom / cellSize);
    for (let x = left; x < right; x += 1)
      for (let y = top; y < bottom; y += 1) cells.add(`${x},${y}`);
  }
  return cells;
}
export function fillObstacleMask(
  buffer: number[] | Uint8Array,
  cellSize: number,
  cols: number,
  rows: number,
  selectors = DEFAULT_SELECTORS,
): void {
  buffer.fill(0);
  for (const rect of getObstacleRects(selectors)) {
    const left = Math.max(0, Math.floor(rect.left / cellSize)),
      right = Math.min(cols, Math.ceil(rect.right / cellSize));
    const top = Math.max(0, Math.floor(rect.top / cellSize)),
      bottom = Math.min(rows, Math.ceil(rect.bottom / cellSize));
    for (let y = top; y < bottom; y += 1)
      for (let x = left; x < right; x += 1) buffer[y * cols + x] = 1;
  }
}
export function punchObstacle(id: string, dx: number, dy: number): void {
  punchDesktopObstacle(id, dx, dy);
}
