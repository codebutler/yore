// What a wallpaper, screensaver or full-window effect draws with: the
// full-desktop layer every desktop visual mounts in (mountDesktopLayer, G5),
// the painter-worker visual built on it (desktopVisual), and the obstacle
// mask of windows, taskbar and icons it should avoid. Implementation lives
// under wallpaper/internal/.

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

export type { DesktopObstacleKind } from "../platform/desktop-obstacles.ts";
