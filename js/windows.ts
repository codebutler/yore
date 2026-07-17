// Thin compat layer over js/window-manager. Existing callers import
// initWindows / layoutWindows / activateWindow / openWindow from this
// module; keeping it as a shim avoids touching every app import site
// in the same change as the WM extraction. Will be folded into apps'
// direct imports as they're refactored.

import { layout, init as initWM } from "./window-manager/index.ts";
export { activateWindow, focusPrevious, removeFromActiveStack } from "./window-manager/index.ts";
import { WINDOW_SEL } from "./window-manager/window-el.ts";

export const layoutWindows = layout;
export const initWindows = initWM;

// Open a minimized window directly (e.g. from the music tile click handler).
export function openWindow(targetId: any) {
  const win = /** @type {HTMLElement & { activate?: () => void } | null} */ (
    document.querySelector(`${WINDOW_SEL}[data-min-id="${targetId}"]`)
  );
  if (!win) return;
  win.classList.remove("minimized");
  delete win.dataset.closed;
  win.activate?.();
}
