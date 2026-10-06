import { desktopObstacleRects, punchDesktopObstacle } from "./renderer/dom/desktop-obstacles.ts";
import type { WidgetId } from "./renderer/types.ts";

export type DesktopObstacleKind = "window" | "taskbar" | "icon";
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
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
export const DEFAULT_DESKTOP_OBSTACLES: readonly DesktopObstacleKind[] = [
  "window",
  "taskbar",
  "icon",
];
export interface DesktopObstacleHost {
  read(kinds: readonly DesktopObstacleKind[]): DesktopObstacleRect[];
  punch(id: string, dx: number, dy: number): void;
}
let owner: { host: DesktopObstacleHost } | null = null;
export function bindDesktopObstacleHost(next: DesktopObstacleHost): () => void {
  if (owner) throw new Error("Desktop obstacle host is already bound");
  const receipt = { host: next };
  owner = receipt;
  return () => {
    if (owner === receipt) owner = null;
  };
}
export function readDesktopObstacles(kinds = DEFAULT_DESKTOP_OBSTACLES): DesktopObstacleRect[] {
  return owner ? owner.host.read(kinds) : desktopObstacleRects(kinds);
}
export function punchObstacle(id: string, dx: number, dy: number): void {
  if (owner) owner.host.punch(id, dx, dy);
  else punchDesktopObstacle(id, dx, dy);
}
