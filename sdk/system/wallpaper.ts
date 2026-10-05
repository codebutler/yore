// What a wallpaper, screensaver or full-window effect draws with: the shared
// cell-grid layer behind the windows (registerLayer) and the obstacle mask of
// windows, taskbar and icons it should avoid. Implementation lives under
// wallpaper/internal/.

export { registerLayer } from "./wallpaper/internal/canvas-grid.ts";
export type { GridDrawState } from "./wallpaper/internal/canvas-grid.ts";
export { fillObstacleMask, getObstacleRects } from "./wallpaper/internal/desktop-obstacles.ts";

export type { DesktopObstacleKind } from "../platform/desktop-obstacles.ts";
