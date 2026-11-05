// A native painter worker's desktop visual. Wren programs use a Canvas on
// Wallpaper.mountDesktopLayer; their VM owns its drawing worker already.
export { desktopVisual } from "./internal/desktop-visual.ts";
export type {
  DesktopObstaclesMessage,
  DesktopVisual,
  DesktopVisualControl,
  DesktopVisualOptions,
} from "./internal/desktop-visual.ts";
