// Browser-level document APIs — loose seam for DOM-free code to access
// document.title and document.hidden without naming lib-dom types.
// These are minimal pass-throughs; apps that need these import here rather
// than touching document directly.

/** Get the current tab title. */
export function getTabTitle(): string {
  return document.title;
}

/** Set the tab title. */
export function setTabTitle(title: string): void {
  document.title = title;
}

/** Check if the current tab/window is hidden (backgrounded). */
export function isTabHidden(): boolean {
  return document.hidden;
}

/** Subscribe to visibility changes (tab hidden ↔ visible).
 *  Returns an unsubscribe function. */
export function onTabVisibilityChange(handler: () => void): () => void {
  document.addEventListener("visibilitychange", handler);
  return () => {
    document.removeEventListener("visibilitychange", handler);
  };
}
