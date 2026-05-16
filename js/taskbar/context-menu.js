// Right-click menu for the taskbar. Minimal — Win95-ish: Show Desktop
// (minimize every window) + Lock Screen (kick off the screensaver).

import { wireContextMenuKeyboard } from '../context-menu-keyboard.js';
import { listWindows } from '../window-manager/index.js';
import { minimizeWindow } from '../window-actions.js';
import { lockScreen } from '../screensaver-orchestrator.js';

const MENU_ID = 'taskbar-context-menu';
let activeUnregister = null;

function close() {
  if (activeUnregister) { activeUnregister(); activeUnregister = null; }
  document.getElementById(MENU_ID)?.remove();
}

function openAt(x, y) {
  close();
  const menu = document.createElement('div');
  menu.id = MENU_ID;
  menu.className = 'cb-context-menu';

  function item(label, onClick) {
    const el = document.createElement('div');
    el.className = 'cb-context-menu-item';
    el.textContent = label;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      close();
      onClick();
    });
    return el;
  }

  function header(text) {
    const el = document.createElement('div');
    el.className = 'cb-context-menu-header';
    el.textContent = text;
    return el;
  }

  menu.appendChild(header('TASKBAR'));
  const sd = item('Show Desktop', () => {
    for (const win of listWindows()) {
      if (!win.classList.contains('minimized') && !win.dataset.closed) {
        minimizeWindow(win);
      }
    }
  });
  const lk = item('Lock Screen', () => lockScreen());
  menu.appendChild(sd);
  menu.appendChild(lk);

  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  menu.style.top  = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';

  activeUnregister = wireContextMenuKeyboard(menu, [
    { el: sd, label: 'Show Desktop', activate: () => {
      for (const win of listWindows()) {
        if (!win.classList.contains('minimized') && !win.dataset.closed) {
          minimizeWindow(win);
        }
      }
    }},
    { el: lk, label: 'Lock Screen', activate: () => lockScreen() },
  ], close);

  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
      close();
      document.removeEventListener('pointerdown', onOutside, true);
    }
    document.addEventListener('pointerdown', onOutside, true);
  }, 0);
}

export function initTaskbarContextMenu() {
  const bar = document.querySelector('cb-taskbar');
  if (!bar) return;
  bar.addEventListener('contextmenu', (e) => {
    // Don't intercept right-click on tray icons (they have their own
    // onContextMenu hook).
    if (e.target.closest('cb-tray-icon')) return;
    e.preventDefault();
    openAt(e.clientX, e.clientY);
  });
}
