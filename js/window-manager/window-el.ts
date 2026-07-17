// window-el.js — the shared "is this a window" selector.
//
// Phase 3b of the shell-migration epic introduced a `:is(cb-window,
// .tk-window)` union here so WM/window-actions queries didn't need to touch
// every call site again once Phase 3c swapped `mountWindow`'s DOM backend to
// `WindowSurface` (sdk/gui/window-surface.ts, a plain `.tk-window` div). The
// migration is now complete — the epic's close-out deleted the `<cb-window>`
// custom element (js/components/cb-window.js) entirely, so every window in
// the app (including the wayland compositor's guest windows) is a
// WindowSurface. The union has collapsed to the single `.tk-window` class;
// this module still exists so callers don't hardcode the class name.

/** CSS selector fragment matching a `WindowSurface`'s `.tk-window` host div.
 *  Compose with an attribute/class/pseudo-class suffix, e.g.
 *  `` `${WINDOW_SEL}[group="${g}"]` `` or `` `${WINDOW_SEL}.active` ``. */
export const WINDOW_SEL = ".tk-window";

/** Walk up from `el` to the nearest window element (a `WindowSurface`'s
 *  `.tk-window` div) — the shared replacement for `el.closest(".tk-window")`
 *  used across window-manager/window-actions/apps. Returns null for a
 *  non-element / detached node the same way `Element.closest` would. */
export function closestWindow(el: unknown) {
  return el && typeof el.closest === "function" ? el.closest(WINDOW_SEL) : null;
}

/** True when `el` itself IS a window element (a WindowSurface's `.tk-window`
 *  div) — the shared replacement for the `el.classList.contains("tk-window")`
 *  fast-path checks scattered through window-actions.js. */
export function isWindowEl(el: unknown) {
  return !!el && !!(el.classList && el.classList.contains("tk-window"));
}
