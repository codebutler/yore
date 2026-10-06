// Shared cross-module state.

import type { WindowHandle } from "../../../platform/renderer/dom/window.ts";

export const CELL = 10;

// The window currently being dragged or resized. Read by the Crosshair
// wallpaper (to snap its crosshairs and label during the operation) and set
// by the windows' drag/resize handlers. This is application state, not browser-global state.
let resizingWindow: WindowHandle | null = null;

export function getResizingWindow() {
  return resizingWindow;
}
export function setResizingWindow(el: WindowHandle | null) {
  resizingWindow = el;
}
