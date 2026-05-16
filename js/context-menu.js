// Generic context-menu opener. Builds a .cb-context-menu (styles in
// cb-player.css) anchored at (x, y), clamped to the viewport, wired
// to outside-click + Escape via the shared keyboard helper.
//
// `items` is an array of:
//   { label, action, disabled?, header?, separator? }
// header / separator items render as non-interactive rows.

import { wireContextMenuKeyboard } from './context-menu-keyboard.js';

const MENU_ID = 'cb-shared-context-menu';
let activeUnregister = null;

export function closeContextMenu() {
  if (activeUnregister) { activeUnregister(); activeUnregister = null; }
  document.getElementById(MENU_ID)?.remove();
}

export function openContextMenu(x, y, items) {
  closeContextMenu();
  const menu = document.createElement('div');
  menu.id = MENU_ID;
  menu.className = 'cb-context-menu';

  const kbItems = [];
  for (const it of items) {
    if (it.header) {
      const el = document.createElement('div');
      el.className = 'cb-context-menu-header';
      el.textContent = it.header;
      menu.appendChild(el);
      continue;
    }
    if (it.separator) {
      const el = document.createElement('div');
      el.className = 'cb-context-menu-separator';
      menu.appendChild(el);
      continue;
    }
    const el = document.createElement('div');
    el.className = 'cb-context-menu-item';
    if (it.disabled) el.classList.add('is-disabled');
    el.textContent = it.label;
    if (!it.disabled) {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeContextMenu();
        try { it.action?.(); } catch (err) { console.error('[context-menu] action threw:', err); }
      });
      kbItems.push({ el, label: it.label, activate: () => it.action?.() });
    }
    menu.appendChild(el);
  }

  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  menu.style.top  = Math.min(y, window.innerHeight - rect.height - 8) + 'px';

  activeUnregister = wireContextMenuKeyboard(menu, kbItems, closeContextMenu);

  // Outside-click closer (deferred so the same pointerdown doesn't close).
  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
      closeContextMenu();
      document.removeEventListener('pointerdown', onOutside, true);
    }
    document.addEventListener('pointerdown', onOutside, true);
  }, 0);
}
