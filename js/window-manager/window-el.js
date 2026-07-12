// window-el.js — the shared, tag-agnostic "is this a window" selector.
//
// Phase 3b of the shell-migration epic. Every WM/cb-window/window-actions
// query today is written against the literal `cb-window` tag. This module
// centralizes a UNION selector so a later phase (3c, swapping mountWindow's
// DOM backend to `WindowSurface` — sdk/gui/window-surface.ts, a plain
// `.tk-window` div) doesn't require touching every query site again: once
// 3c starts constructing WindowSurfaces, they already match every selector
// built from `WINDOW_SEL`.
//
// Purely additive today — nothing in the app constructs a WindowSurface
// yet, so the `.tk-window` half of the union matches nothing at runtime.
// Every query built from `WINDOW_SEL` resolves EXACTLY as it did when
// hardcoded to `cb-window` alone.

/** CSS selector fragment matching either a real `<cb-window>` custom
 *  element or a `WindowSurface`'s `.tk-window` host div. Compose with an
 *  attribute/class/pseudo-class suffix, e.g.
 *  `` `${WINDOW_SEL}[group="${g}"]` `` or `` `${WINDOW_SEL}.active` ``. */
export const WINDOW_SEL = ":is(cb-window, .tk-window)";

/** Walk up from `el` to the nearest window element (a `<cb-window>` or a
 *  `WindowSurface`'s `.tk-window` div) — the tag-agnostic replacement for
 *  `el.closest("cb-window")`. Returns null for a non-element / detached
 *  node the same way `Element.closest` would. */
export function closestWindow(el) {
  return el && typeof el.closest === "function" ? el.closest(WINDOW_SEL) : null;
}

/** True when `el` itself IS a window element (cb-window custom element,
 *  tagName `CB-WINDOW`, or a WindowSurface's `.tk-window` div) — the
 *  tag-agnostic replacement for the `el.tagName === "CB-WINDOW"` fast-path
 *  checks scattered through window-actions.js. */
export function isWindowEl(el) {
  return (
    !!el && (el.tagName === "CB-WINDOW" || !!(el.classList && el.classList.contains("tk-window")))
  );
}
