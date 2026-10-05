// Semantic obstacle queries used by wallpaper toys. Browser geometry and
// window mutation are implemented by the platform renderer.
import {
  readDesktopObstacles,
  punchObstacle as punchDesktopObstacle,
  DEFAULT_DESKTOP_OBSTACLES,
} from "../../../platform/desktop-obstacles.ts";

export function getObstacleRects(kinds = DEFAULT_DESKTOP_OBSTACLES) {
  return readDesktopObstacles(kinds);
}
export function getObstacleCellSet(
  cellSize: number,
  kinds = DEFAULT_DESKTOP_OBSTACLES,
): Set<string> {
  const cells = new Set<string>();
  for (const rect of getObstacleRects(kinds)) {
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
  kinds = DEFAULT_DESKTOP_OBSTACLES,
): void {
  buffer.fill(0);
  for (const rect of getObstacleRects(kinds)) {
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
