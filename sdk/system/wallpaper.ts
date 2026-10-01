// What a wallpaper, screensaver or full-window effect draws with: the
// full-desktop layer every desktop visual mounts in (mountDesktopLayer, G5),
// the shared cell-grid layer behind the windows (registerLayer, until G5's
// Stage 2 moves its layers onto the desktop layer) and the obstacle mask of
// windows, taskbar and icons it should avoid. Implementation lives under
// wallpaper/internal/.

export { registerLayer } from "./wallpaper/internal/canvas-grid.ts";
export type { GridDrawState } from "./wallpaper/internal/canvas-grid.ts";
export { fillObstacleMask, getObstacleRects } from "./wallpaper/internal/desktop-obstacles.ts";
export { mountDesktopLayer } from "./wallpaper/internal/desktop-layer.ts";
export type {
  DesktopLayer,
  DesktopLayerKind,
  DesktopLayerOptions,
} from "./wallpaper/internal/desktop-layer.ts";
export { desktopVisual } from "./wallpaper/internal/desktop-visual.ts";
export type {
  DesktopObstaclesMessage,
  DesktopVisual,
  DesktopVisualControl,
  DesktopVisualOptions,
} from "./wallpaper/internal/desktop-visual.ts";
