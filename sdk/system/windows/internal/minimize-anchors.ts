// Where a window minimizes to. The taskbar publishes each task button as its
// window's anchor; the tray publishes each icon under its tray id, and a
// window mounted with a `trayId` (a tray-resident app such as Egg) falls
// back to that icon. Window actions measure the anchor and hand the
// renderer a rectangle, so no renderer looks a shell control up by an id
// string and every renderer animates to the same place.

import type { Widget, Window } from "../../../gui/toolkit.ts";
import type { WindowEffectRect } from "../../../platform/renderer/window-effects.ts";

type Dispose = () => void;

const windowAnchors = new WeakMap<Window, Widget>();
const windowTrays = new WeakMap<Window, string>();
const trayAnchors = new Map<string, Widget>();

/** The taskbar: `anchor` is `win`'s button until the returned release. */
export function publishWindowAnchor(win: Window, anchor: Widget): Dispose {
  windowAnchors.set(win, anchor);
  return () => {
    if (windowAnchors.get(win) === anchor) windowAnchors.delete(win);
  };
}

/** The tray: `anchor` is the icon for `trayId` until the returned release. */
export function publishTrayAnchor(trayId: string, anchor: Widget): Dispose {
  trayAnchors.set(trayId, anchor);
  return () => {
    if (trayAnchors.get(trayId) === anchor) trayAnchors.delete(trayId);
  };
}

/** A window that minimizes into a tray icon when it has no task button. */
export function setWindowTrayAnchor(win: Window, trayId: string | null | undefined): void {
  if (trayId) windowTrays.set(win, trayId);
  else windowTrays.delete(win);
}

/** Where `win` minimizes to, in viewport pixels; null when nothing shows it. */
export function minimizeAnchorRect(win: Window): WindowEffectRect | null {
  const trayId = windowTrays.get(win);
  for (const anchor of [windowAnchors.get(win), trayId ? trayAnchors.get(trayId) : undefined]) {
    if (!anchor || anchor.lifecycle !== "mounted") continue;
    const rect = anchor.measure();
    if (rect.width <= 0 || rect.height <= 0) continue;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }
  return null;
}
