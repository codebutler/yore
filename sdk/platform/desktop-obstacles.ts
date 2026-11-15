// What a desktop obstacle is (a window, the taskbar, a desktop icon), as
// values an interactive wallpaper reads. The window system and the shell
// publish them; sdk/system/wallpaper/internal/desktop-obstacles.ts measures
// them, the same way on every renderer.
import type { WidgetId } from "./renderer/types.ts";

export type DesktopObstacleKind = "window" | "taskbar" | "icon";
/** One visible obstacle, with its bounds in desktop pixels. */
export interface DesktopObstacleRect {
  /** Which one it is, kept while it stays on the desktop (a window that
   *  moves keeps its id). */
  readonly id: string;
  /** A window, the taskbar, or a desktop icon. */
  readonly kind: DesktopObstacleKind;
  /** For a window, its frame widget's id — the one `Window.frameId()`
   *  reports — so the window system can name it; null for anything else,
   *  and for a window the renderer did not build as an application frame.
   *  A correlation token only: it resolves nothing. */
  readonly frame: WidgetId | null;
  /** The left edge in desktop pixels. */
  readonly left: number;
  /** The top edge in desktop pixels. */
  readonly top: number;
  /** The right edge in desktop pixels. */
  readonly right: number;
  /** The bottom edge in desktop pixels. */
  readonly bottom: number;
}
export const DEFAULT_DESKTOP_OBSTACLES: readonly DesktopObstacleKind[] = [
  "window",
  "taskbar",
  "icon",
];
