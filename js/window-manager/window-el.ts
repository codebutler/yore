// window-el.js — the shared "is this a window" selector.
//
// Phase 3b of the shell-migration epic introduced a `:is(yore-window,
// .yore-window)` union here so WM/window-actions queries didn't need to touch
// every call site again once Phase 3c swapped `mountWindow`'s DOM backend to
// `WindowSurface` (sdk/gui/window-surface.ts, a plain `.yore-window` div). The
// migration is now complete — the epic's close-out deleted the `<yore-window>`
// custom element (js/components/yore-window.js) entirely, so every window in
// the app (including the wayland compositor's guest windows) is a
// WindowSurface. The union has collapsed to the single `.yore-window` class;
// this module still exists so callers don't hardcode the class name.

/** Shape of the snapshot js/html-canvas.ts's `captureWindow` resolves —
 *  declared structurally here (rather than imported) so this leaf module
 *  stays dependency-free. */
export interface WindowSnapshot {
  canvas: HTMLCanvasElement;
  rect: { left: number; top: number; width: number; height: number };
  dpr: number;
}

/** A mounted window's `.yore-window` host element, including the expando
 *  fields/methods the window-manager layer stamps onto it. The bulk of the
 *  app-facing expandos (`$root`, `setTitle`, `applyHeight`, `_instance`,
 *  `_closeAction`, `_closePrompt`, `_geomKey`, …) are already declared on
 *  the GLOBAL `HTMLElement` augmentation in js/types/globals.d.ts — this
 *  interface only adds the WM-internal ones missing there. Every member is
 *  optional, so a plain HTMLElement (querySelector result, registry entry)
 *  is assignable unchanged. */
export interface WindowEl extends HTMLElement {
  /** Raise + focus (taskbar restore path — see js/windows.ts's openWindow). */
  activate?: () => void;
  /** Dialog-helper dismiss hook (Esc / backdrop-click routes here). */
  _onDialogDismiss?: () => void;
  _modalTeardown?: () => void | Promise<void>;
  /** May return a Promise that resolves when the close animation finishes. */
  _sheetTeardown?: () => void | Promise<void>;
  /** Pending fade-out timer set by the hide paths (window-actions). */
  _hideTimer?: ReturnType<typeof setTimeout> | null;
  /** Stashed capture from genie-minimize, poured back out on restore. */
  _genieSnapshot?: WindowSnapshot | null;
  /** Inline geometry stashed before maximize/snap, restored after. */
  _preMaxRect?: { left: string; top: string; width: string; height: string };
  /** App key handler (WindowSurface's setKeyHandler stores it here; the WM's
   *  activation path bridges it onto the keyboard broker stack). */
  _keyHandler?: ((e: KeyboardEvent) => boolean | void) | null;
}

/** CSS selector fragment matching a `WindowSurface`'s `.yore-window` host div.
 *  Compose with an attribute/class/pseudo-class suffix, e.g.
 *  `` `${WINDOW_SEL}[group="${g}"]` `` or `` `${WINDOW_SEL}.active` ``. */
export const WINDOW_SEL = ".yore-window";

/** Walk up from `el` to the nearest window element (a `WindowSurface`'s
 *  `.yore-window` div) — the shared replacement for `el.closest(".yore-window")`
 *  used across window-manager/window-actions/apps. Returns null for a
 *  non-element / detached node the same way `Element.closest` would. */
export function closestWindow(el: unknown): WindowEl | null {
  const node = el as { closest?: (sel: string) => Element | null } | null | undefined;
  return node && typeof node.closest === "function"
    ? (node.closest(WINDOW_SEL) as WindowEl | null)
    : null;
}

/** True when `el` itself IS a window element (a WindowSurface's `.yore-window`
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
  const win = isWindowEl(el) ? el : closestWindow(el);
  return !!win && win.classList.contains("minimized");
}

/** True when a named window is currently visible (exists, not minimized, not
 *  closed) — the DOM-free replacement for document.querySelector() queries
 *  that app code uses to check window visibility. */
export function isNamedWindowVisible(name: string): boolean {
  const win = document.querySelector(`${WINDOW_SEL}[name="${name}"]`) as WindowEl | null;
  return !!win && !win.classList.contains("minimized") && !win.dataset.closed;
}
