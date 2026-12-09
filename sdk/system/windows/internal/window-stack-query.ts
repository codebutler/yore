// The desktop's answer to "which window is frontmost at this point", over the
// window system's own stacking (each window's authored z-index — the same
// order `DesktopWindowSystem.focusPrevious` sorts by). Installed into
// sdk/platform/window-stack.ts by the shell.

import type { Window } from "../../../gui/toolkit.ts";
import type { WidgetId } from "../../../platform/renderer/types.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

/** The semantic window's renderer frame identity, without exposing toolkit internals to hosts. */
export function windowFrameId(win: Window): WidgetId {
  return windowSystem(win).frameId();
}

/** What the query needs of a window — values only. */
export interface StackedWindow {
  frameId(): string;
  /** Presented on this desktop: mounted, visible, not minimized, not closed,
   *  not on another virtual desktop. */
  shown(): boolean;
  frame(): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  z(): number;
}

/** Among the shown windows whose frame contains (x, y), the highest; a tie
 *  goes to the later one (it was registered, so raised, later). */
export function frontmostAt(
  windows: readonly StackedWindow[],
  x: number,
  y: number,
  excludeFrameId?: string,
): string | null {
  let best: StackedWindow | null = null;
  for (const win of windows) {
    if (!win.shown()) continue;
    if (excludeFrameId !== undefined && win.frameId() === excludeFrameId) continue;
    const { left, top, width, height } = win.frame();
    if (x < left || x >= left + width || y < top || y >= top + height) continue;
    if (!best || win.z() >= best.z()) best = win;
  }
  return best ? best.frameId() : null;
}

export function stackedWindow(win: Window): StackedWindow {
  return {
    frameId: () => String(windowSystem(win).frameId()),
    shown: () => win._presentationAlive() && !win.isSuspended(),
    frame: () => win.frame(),
    z: () => windowSystem(win).authoredGeometry().zIndex ?? 0,
  };
}
