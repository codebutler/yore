// Thin compatibility shim over the system menu primitive (js/menu.js).
// Existing callers pass an items array like:
//   [{ label, action, disabled? }, { header }, { separator }, ...]
// openMenu's spec is a strict superset, so we forward verbatim.
//
// New code should import from ./menu.js directly — that's where
// submenu support, the triangle trick, and lazy items live.

import { openMenu, closeAllMenus } from './menu.js';

export function openContextMenu(x, y, items) {
  return openMenu({ x, y, items });
}

export function closeContextMenu() {
  closeAllMenus();
}
