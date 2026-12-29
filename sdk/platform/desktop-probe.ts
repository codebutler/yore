// Which widget is at a point of the desktop, whatever it is in: a window, a
// dialog, a menu, the taskbar. The host's renderer answers with identities
// only; what they are called is the toolkit's to say (`sdk/gui/internal/
// widget-path.ts`).
//
// ON LINUX (not built; the seam is registered `unavailable` there) every app
// is a process of its own, and the desktop has only its surfaces. It would go:
//  1. The desktop (`yore-compositor`) binds this seam. `at` asks its scene for
//     the surface under the point, as pointer input already does.
//  2. The desktop's own surfaces (taskbar, menus, dialogs) answer as here.
//  3. For an app's surface, `root` is its window's id and `path` is empty: the
//     desktop knows the app, the title and the surface's place, no more.
//  4. The desktop registers a widget source (`registerWidgetSource`) whose
//     answer comes from the app's process, by a new request on the channel the
//     two already share: `describe { surface, x, y }`, in surface coordinates.
//  5. The app answers from its own Skia scene with this same `at`, then
//     `widgetSteps`: `{ bounds, steps, secrets }`. A worker app asks its worker
//     as in the browser, inside its own process.
//  6. `secrets` come with the answer: only the app knows its password fields.
//  7. No answer in 300 ms, or no Yore app (a GTK window): the note keeps the
//     app id, the title and the rectangle, and the picture has that window
//     blacked out, since nobody said what in it is secret.
//  8. The outline follows the pointer from the same answers, one question at a
//     time, the newest point winning.
//  9. The picture is the compositor's own (`linux-desktop/capture.ts`).
// 10. The key and the mode live in the desktop's process; `desktop-input-grab`
//     sits in front of the compositor's `wl_seat`, so no app hears of it.

import type { WidgetId } from "./renderer/widget-id-contract.ts";

export interface DesktopProbeHit {
  /** The window, menu or bar the widget is in. */
  readonly root: WidgetId;
  /** From that root to the widget at the point, both included. */
  readonly path: readonly WidgetId[];
}

export interface DesktopProbe {
  /** The frontmost widget at (x, y), in desktop pixels, passing over the
   *  roots in `skip`; null for none. */
  at(x: number, y: number, skip?: ReadonlySet<WidgetId>): DesktopProbeHit | null;
}

let bound: DesktopProbe | null = null;

export function bindDesktopProbe(probe: DesktopProbe): () => void {
  if (bound) throw new Error("Desktop probe already bound");
  bound = probe;
  return () => {
    if (bound === probe) bound = null;
  };
}

/** The host's probe, or null where the desktop cannot look into its windows. */
export function desktopProbe(): DesktopProbe | null {
  return bound;
}
