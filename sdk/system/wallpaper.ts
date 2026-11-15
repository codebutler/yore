/**
 * Content shown across the desktop: a wallpaper behind windows or a screensaver above them.
 * A layer takes ordinary widgets, including a window's content without its frame.
 * Wren canvases paint in their program's drawing thread.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for Box
 * import "system/wallpaper" for Wallpaper
 * var layer = Wallpaper.mountDesktopLayer(Box.new(), {"kind": "wallpaper"})
 * System.print(layer.kind) //> wallpaper
 * layer.dispose()
 * ```
 * @wren-service
 */
export { getObstacleRects } from "./wallpaper/internal/desktop-obstacles.ts";
export { mountDesktopLayer, DesktopLayer } from "./wallpaper/internal/desktop-layer.ts";
export type { DesktopLayerKind, DesktopLayerOptions } from "./wallpaper/internal/desktop-layer.ts";
export type { DesktopObstacleKind, DesktopObstacleRect } from "../platform/desktop-obstacles.ts";
