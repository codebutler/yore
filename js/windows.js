// Thin compat layer over js/window-manager. Existing callers import
// initWindows / layoutWindows / activateWindow / openWindow / archive
// thunks from this module; keeping it as a shim avoids touching every
// app import site in the same change as the WM extraction. Will be
// folded into apps' direct imports as they're refactored.

import { layout, init as initWM } from './window-manager/index.js';
export {
  activateWindow,
  focusPrevious,
  removeFromActiveStack,
} from './window-manager/index.js';

export const layoutWindows = layout;
export const initWindows = initWM;

export function showArchive(btn) {
  btn.closest('cb-window')?.toggleArchive(true);
}
export function hideArchive(btn) {
  btn.closest('cb-window')?.toggleArchive(false);
}

// Open a minimized window directly (e.g. from the music tile click handler).
export function openWindow(targetId) {
  const win = document.querySelector(`cb-window[data-min-id="${targetId}"]`);
  if (!win) return;
  win.classList.remove('minimized');
  delete win.dataset.minId;
  const icon = document.querySelector(`cb-dock-icon[data-target="${targetId}"]`);
  if (icon) icon.setAttribute('empty', '');
  // Bring to front via the activateWindow re-export.
  win.activate?.();
}
