/**
 * The desktop a program runs on: how big it is, the grid it is laid out
 * on, and what stands on it — the windows, the taskbar and the icons a
 * wallpaper draws around.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * System.print(Screen.width() >= 0) //> true
 * ```
 *
 * @wren-service
 */

import { viewport } from "../platform/viewport.ts";
import { CELL } from "./windows/internal/state.ts";
import { getObstacleRects } from "./wallpaper/internal/desktop-obstacles.ts";

/** A rectangle on the desktop, in pixels from its top-left corner. */
export interface ScreenRect {
  /** Its left edge, in pixels from the desktop's left. */
  readonly left: number;
  /** Its top edge, in pixels from the desktop's top. */
  readonly top: number;
  /** How wide it is, in pixels. */
  readonly width: number;
  /** How tall it is, in pixels. */
  readonly height: number;
}

/**
 * The desktop's width, in pixels.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * var wide = Screen.width() > 1200
 * System.print(wide is Bool) //> true
 * ```
 */
export function width(): number {
  return viewport().width;
}

/**
 * The desktop's height, in pixels.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * System.print(Screen.height() >= 0) //> true
 * ```
 */
export function height(): number {
  return viewport().height;
}

/**
 * The size of one cell of the desktop's grid, in pixels.
 *
 * Windows snap to it and the desktop's blueprint lines are drawn on it, so a
 * wallpaper that keeps to it lines up with everything else.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * System.print(Screen.cell()) //> 10
 * ```
 * @wren-int
 */
export function cell(): number {
  return CELL;
}

/**
 * What stands on the desktop now: every window that is not minimized, the
 * taskbar and the desktop's icons, as rectangles.
 *
 * Ask when you need it (a wallpaper asks before each step of its
 * simulation): the user moves windows at any time.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * for (r in Screen.obstacles()) System.print("%(r.left),%(r.top) %(r.width)x%(r.height)")
 * System.print(Screen.obstacles() is List) //> true
 * ```
 */
export function obstacles(): ScreenRect[] {
  return getObstacleRects().map((r) => ({
    left: r.left,
    top: r.top,
    width: r.right - r.left,
    height: r.bottom - r.top,
  }));
}
