// What stands on the desktop, as Screen.obstacles hands it over: the
// renderer's rectangles, each named — its kind, a stable id, and for an
// app's window the AppWindow a program can act on (B5 of the game-rewrite
// readiness plan: Chomp keeps pellets per obstacle, Arkanoid collapses the
// window it hits). Pure over its lookups, so it is tested headless.

import type { Window } from "../../../gui/toolkit.ts";
import type { DesktopObstacleRect } from "../../../platform/desktop-obstacles.ts";
import type { WidgetId } from "../../../platform/renderer/types.ts";
import type { AppWindow } from "../../scripting/apps.ts";
import type { ScreenRect } from "../../screen.ts";

export interface ObstacleLookups {
  /** The desktop window whose frame widget is `frame`, if there is one. */
  windowOf(frame: WidgetId): Window | null;
  /** The AppWindow of an app's window (null: a window of no app). */
  appWindowOf(win: Window): Promise<AppWindow | null>;
}

export async function describeObstacles(
  rects: readonly DesktopObstacleRect[],
  lookups: ObstacleLookups,
): Promise<ScreenRect[]> {
  return Promise.all(
    rects.map(async (r) => {
      const win = r.frame === null ? null : lookups.windowOf(r.frame);
      return {
        left: r.left,
        top: r.top,
        width: r.right - r.left,
        height: r.bottom - r.top,
        id: r.id,
        kind: r.kind,
        window: win ? await lookups.appWindowOf(win) : null,
      };
    }),
  );
}
