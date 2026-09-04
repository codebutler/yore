// window-el.js — the shared "is this a window" selector.
//
// Phase 3b of the shell-migration epic introduced a `:is(yore-window,
// .yore-window)` union here so WM/window-actions queries didn't need to touch
// every call site again once Phase 3c swapped `mountWindow`'s DOM backend to
// a plain `.yore-window` frame. The
// migration is now complete — the epic's close-out deleted the `<yore-window>`
// custom element (js/components/yore-window.js) entirely, so every window in
// the app (including the wayland compositor's guest windows) is a
// renderer-owned frames. The union has collapsed to the single `.yore-window` class;
// this module still exists so callers don't hardcode the class name.

import { windowAt, windowHandle } from "../../sdk/platform/window.ts";

/** A mounted window's renderer-owned `.yore-window` host element. */
export interface WindowEl extends HTMLElement {}

/** CSS selector fragment matching a renderer-owned `.yore-window` host div.
 *  Compose with an attribute/class/pseudo-class suffix, e.g.
 *  `` `${WINDOW_SEL}[group="${g}"]` `` or `` `${WINDOW_SEL}.active` ``. */
export const WINDOW_SEL = ".yore-window";

/** Walk up from `el` to the nearest window element (a renderer-owned
 *  `.yore-window` div) — the shared replacement for `el.closest(".yore-window")`
 *  used across window-manager/window-actions/apps. Returns null for a
 *  non-element / detached node the same way `Element.closest` would. */
export function closestWindow(el: unknown): WindowEl | null {
  const node = el as { closest?: (sel: string) => Element | null } | null | undefined;
  return node && typeof node.closest === "function"
    ? (node.closest(WINDOW_SEL) as WindowEl | null)
    : null;
}

/** True when `el` itself IS a window element (a renderer-owned `.yore-window`
 *  div) — the shared replacement for the `el.classList.contains("yore-window")`
 *  fast-path checks scattered through window-actions.js. */
export function isWindowEl(el: unknown): el is WindowEl {
  const node = el as { classList?: DOMTokenList } | null | undefined;
  return !!node && !!(node.classList && node.classList.contains("yore-window"));
}

/** True when an opaque window handle currently carries `.minimized` — the
 *  DOM-free replacement for `el.classList.contains("minimized")` a nodom
 *  caller (`js/apps/snake/app.ts`) uses instead of unwrapping the handle
 *  itself. */
export function isWindowMinimized(el: unknown): boolean {
  const existing = windowAt(el);
  if (existing) return existing.flag("minimized");
  const win = closestWindow(el);
  return !!win && windowHandle(win).flag("minimized");
}

/** True when an opaque window handle currently carries the closed flag —
 *  a window mid-hide-fade, or `startClosed` at mount. */
export function isWindowClosed(el: unknown): boolean {
  const existing = windowAt(el);
  if (existing) return existing.flag("closed");
  const win = closestWindow(el);
  return !!win && windowHandle(win).flag("closed");
}
