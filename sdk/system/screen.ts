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
import { describeObstacles } from "./screen/internal/obstacles.ts";
import type { AppWindow } from "./scripting/apps.ts";

/** What stands on the desktop: a window, the taskbar, or a desktop icon. */
export type ObstacleKind = "window" | "taskbar" | "icon";

/** Something standing on the desktop, in pixels from its top-left corner. */
export interface ScreenRect {
  /** Its left edge, in pixels from the desktop's left. */
  readonly left: number;
  /** Its top edge, in pixels from the desktop's top. */
  readonly top: number;
  /** How wide it is, in pixels. */
  readonly width: number;
  /** How tall it is, in pixels. */
  readonly height: number;
  /** Which one it is, the same each time it is asked for while it stays
   *  on the desktop (a window that moves keeps its id). */
  readonly id: string;
  /** A window, the taskbar, or a desktop icon. */
  readonly kind: ObstacleKind;
  /** The app's window it is, to act on (`collapse`, `setBounds`); null for
   *  the taskbar, an icon, or a window of no app (a dialog's). */
  readonly window: AppWindow | null;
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
 * simulation): the user moves windows at any time. Each one says what it
 * is (`kind`), which one it is (`id`, kept while it stays), and for an
 * app's window the window itself (`window`), so a game can roll up the
 * window it hits.
 *
 * @example
 * ```wren
 * import "system/screen" for Screen
 * for (r in Screen.obstacles()) System.print("%(r.kind) %(r.left),%(r.top) %(r.width)x%(r.height)")
 * System.print(Screen.obstacles() is List) //> true
 * ```
 */
export async function obstacles(): Promise<ScreenRect[]> {
  const rects = getObstacleRects();
  if (!rects.some((r) => r.frame !== null)) return describeObstacles(rects, NO_WINDOWS);
  const [{ desktopWindowSystem }, { windowSystem }, { appWindowOf }] = await Promise.all([
    import("./windows/internal/desktop-window-binding.ts"),
    import("../gui/internal/window-system.ts"),
    import("./scripting/internal/app-windows.ts"),
  ]);
  const windows = desktopWindowSystem().windows();
  return describeObstacles(rects, {
    windowOf: (frame) => windows.find((w) => windowSystem(w).frameId() === frame) ?? null,
    appWindowOf,
  });
}

const NO_WINDOWS = {
  windowOf: () => null,
  appWindowOf: async () => null,
};
