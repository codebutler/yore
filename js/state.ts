// Shared cross-module state.

export const CELL = 10;

// The window currently being dragged or resized. Read by canvas-grid (to snap
// crosshairs and label during the operation) and set by windows.js drag/resize
// handlers. This is application state, not browser-global state.
let resizingWindow: HTMLElement | null = null;

export function getResizingWindow() {
  return resizingWindow;
}
export function setResizingWindow(el: HTMLElement | null) {
  resizingWindow = el;
}
