// Shared cross-module state.

export const CELL = 10;

// The window currently being dragged or resized. Read by canvas-grid (to snap
// crosshairs and label during the operation) and set by windows.js drag/resize
// handlers. Kept on window.__resizingWindow for back-compat with code paths
// that still read it directly.
export function getResizingWindow() {
  return window.__resizingWindow || null;
}
export function setResizingWindow(el: HTMLElement | null) {
  window.__resizingWindow = el;
}
