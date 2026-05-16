// Right-click context menu on the desktop. Lists everything in
// js/app-registry.js, grouped by kind. Apps are dynamic-imported on
// first launch — no app code is loaded at boot beyond what main.js needs.
// Adding a new toy is a one-line entry in app-registry.js.

import { APPS, isAppActive, launchApp } from './app-registry.js';
import { wireContextMenuKeyboard } from './context-menu-keyboard.js';

const DESKTOP_GUARD = 'cb-window, cb-taskbar, cb-desktop-icon, .cb-context-menu, a, button, input, textarea, select, label, #content > h1';
const MENU_ID = 'desktop-context-menu';

const SECTION_LABELS = {
  app:       'APPS',
  game:      'GAMES',
  wallpaper: 'WALLPAPERS',
};

function sectionsFromRegistry() {
  // Group registry entries by kind, sorted alphabetically within each group.
  // Skips entries marked `inMenu: false` — shells (About / Work / etc.)
  // already live in the dock and shouldn't double up here.
  // This whole module gets rewritten in the desktop-icons step (wallpapers-
  // only menu, apps move to the Start menu). For now it just covers the
  // new kind names so the existing right-click flow keeps working.
  const byKind = { app: [], game: [], wallpaper: [] };
  for (const [id, entry] of Object.entries(APPS)) {
    if (entry.inMenu === false) continue;
    byKind[entry.kind]?.push({ id, label: entry.label });
  }
  const sections = [];
  for (const kind of ['app', 'game', 'wallpaper']) {
    byKind[kind].sort((a, b) => a.label.localeCompare(b.label));
    if (byKind[kind].length) {
      sections.push({ header: SECTION_LABELS[kind], items: byKind[kind] });
    }
  }
  return sections;
}

export function initDesktopMenu() {
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest && e.target.closest(DESKTOP_GUARD)) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY);
  });
}

// Holds the live unregister-keyboard fn so closeMenu() can tear it down
// even when triggered from outside (outside-click, Escape, or item click).
let activeUnregister = null;
function closeMenu() {
  if (activeUnregister) { activeUnregister(); activeUnregister = null; }
  const m = document.getElementById(MENU_ID);
  if (m) m.remove();
}

function openMenu(x, y) {
  closeMenu();
  const menu = document.createElement('div');
  menu.id = MENU_ID;
  menu.className = 'cb-context-menu';

  const kbItems = [];
  for (const section of sectionsFromRegistry()) {
    const header = document.createElement('div');
    header.className = 'cb-context-menu-header';
    header.textContent = section.header;
    menu.appendChild(header);

    for (const item of section.items) {
      const el = document.createElement('div');
      el.className = 'cb-context-menu-item';
      if (isAppActive(item.id)) el.classList.add('is-current');
      el.textContent = item.label;
      // Fire on pointerdown to win the race with the outside-click closer.
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        // launchApp handles toggle (windowed) and mutual-exclusion
        // (wallpapers). Snake takes click coords; everything else ignores
        // them, so we always pass them.
        launchApp(item.id, x, y);
      });
      menu.appendChild(el);
      kbItems.push({
        el,
        label: item.label,
        activate: () => launchApp(item.id, x, y),
      });
    }
  }

  document.body.appendChild(menu);
  // Clamp after mount so we know the real menu size.
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  menu.style.top  = Math.min(y, window.innerHeight - rect.height - 8) + 'px';

  activeUnregister = wireContextMenuKeyboard(menu, kbItems, closeMenu);

  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
      closeMenu();
      document.removeEventListener('pointerdown', onOutside, true);
    }
    document.addEventListener('pointerdown', onOutside, true);
  }, 0);
}
