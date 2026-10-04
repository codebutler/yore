// sdk/platform/tab.ts — the browser tab's title + visibility state (#627).
//
// A small, self-contained slice of the DOM boundary: `document.title` and
// `document.hidden` (the Page Visibility API), and nothing else. `sdk/platform/`
// is the ONLY layer allowed to name lib-dom types (see dom.ts's header) — a
// program module (apps/**, js/lib/**, js/**) that needs to read/write the
// tab title or react to backgrounding imports these functions instead of
// touching `document` itself.

import type { Dispose } from "./renderer/dom/dom.ts";

/** The current tab title (`document.title`). */
export function getTabTitle(): string {
  return document.title;
}

/** Set the tab title (`document.title = …`). */
export function setTabTitle(title: string): void {
  document.title = title;
}

/** True when the tab/window is hidden (backgrounded) — `document.hidden`. */
export function isTabHidden(): boolean {
  return document.hidden;
}

/** Subscribe to `visibilitychange` (tab hidden ↔ visible). Returns a
 *  disposer that removes the listener. */
export function onTabVisibilityChange(handler: () => void): Dispose {
  document.addEventListener("visibilitychange", handler);
  return () => document.removeEventListener("visibilitychange", handler);
}
