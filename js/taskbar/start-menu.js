// Start menu — reads /Applications from the VFS and renders an anchored
// modal above the start button. Folders (e.g. /Applications/Games) become
// nested submenus.
//
// Keyboard nav uses context-menu-keyboard.js (the same helper desktop-menu
// uses), giving us arrows / Enter / Esc / type-to-jump for free.

import { list as vfsList } from '../vfs/index.js';
import { APPS, launchApp } from '../app-registry.js';
import { wireContextMenuKeyboard } from '../context-menu-keyboard.js';
import { lockScreen } from '../screensaver-orchestrator.js';

let menuEl = null;
let activeUnregister = null;
let activeOnClose = null;

function closeMenu() {
  if (activeUnregister) { activeUnregister(); activeUnregister = null; }
  if (menuEl) {
    const el = menuEl;
    menuEl = null;
    el.classList.remove('open');
    el.classList.add('closing');
    // Wait for the CSS close transition to finish, then yank the DOM.
    setTimeout(() => el.remove(), 200);
  }
  removeSubmenu();
  document.querySelector('cb-start-button')?.classList.remove('open');
  document.removeEventListener('pointerdown', onOutsidePointer, true);
  activeOnClose = null;
}

function onOutsidePointer(e) {
  if (!menuEl) return;
  if (menuEl.contains(e.target)) return;
  if (activeSubmenu && activeSubmenu.contains(e.target)) return;
  // Click on the start button itself: let its own click handler toggle.
  if (e.target.closest('cb-start-button')) return;
  closeMenu();
}

async function openMenu() {
  if (menuEl) { closeMenu(); return; }

  const startBtn = document.querySelector('cb-start-button');
  if (!startBtn) return;

  menuEl = document.createElement('cb-start-menu');
  menuEl.className = 'cb-start-menu';

  // Banner — replaces the removed h1 footer as the personal-branding
  // surface.
  const banner = document.createElement('div');
  banner.className = 'cb-start-banner';
  banner.textContent = 'eric@codebutler:~ $';
  menuEl.appendChild(banner);

  const items = await buildItems('/Applications');
  // Append static items (Lock Screen) — separator before, fixed position
  // at the bottom of the menu.
  items.push({ separator: true });
  items.push({
    label: 'Lock Screen',
    icon: 'px-lock',
    activate: () => lockScreen(),
  });

  const kbItems = [];
  for (const it of items) {
    if (it.separator) {
      const sep = document.createElement('div');
      sep.className = 'cb-start-separator';
      menuEl.appendChild(sep);
      continue;
    }
    const row = document.createElement('div');
    row.className = 'cb-start-item';
    if (it.icon) {
      const ico = document.createElement('span');
      ico.className = 'cb-start-icon px-icon ' + it.icon;
      row.appendChild(ico);
    }
    const label = document.createElement('span');
    label.className = 'cb-start-label';
    label.textContent = it.label;
    row.appendChild(label);
    if (it.submenuPath || it.submenuItems) {
      const arrow = document.createElement('span');
      arrow.className = 'cb-start-arrow';
      arrow.textContent = '▸';
      row.appendChild(arrow);
    }
    const isFolder = !!(it.submenuPath || it.submenuItems);
    if (isFolder) {
      // Hover to open the submenu (Win95/Mac behavior). Pointerdown
      // also opens (so click works for keyboard users).
      row.addEventListener('pointerenter', () => showSubmenu(row, it));
      row.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showSubmenu(row, it);
      });
    } else {
      // Hovering a leaf item dismisses any open submenu so the user
      // isn't left with a stale flyout from a different row.
      row.addEventListener('pointerenter', removeSubmenu);
      row.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        it.activate();
      });
    }
    menuEl.appendChild(row);
    kbItems.push({ el: row, label: it.label, activate: () => {
      if (it.submenuPath || it.submenuItems) showSubmenu(row, it);
      else it.activate();
    }});
  }

  document.body.appendChild(menuEl);

  // Anchor: bottom-aligned with the start button, opens upward.
  const btnRect = startBtn.getBoundingClientRect();
  menuEl.style.left = btnRect.left + 'px';
  menuEl.style.bottom = (window.innerHeight - btnRect.top) + 'px';

  startBtn.classList.add('open');
  // Trigger the open animation by adding the class after mount so the
  // transition starts from the pre-state.
  requestAnimationFrame(() => menuEl?.classList.add('open'));
  activeUnregister = wireContextMenuKeyboard(menuEl, kbItems, closeMenu);
  activeOnClose = closeMenu;

  // Defer the outside-click listener so the same pointerdown that
  // opened the menu doesn't immediately close it.
  setTimeout(() => {
    document.addEventListener('pointerdown', onOutsidePointer, true);
  }, 0);
}

async function buildItems(path) {
  const entries = await vfsList(path);
  // Sort: folders first, then files; alphabetical within each group.
  // An app entry with `subItems()` defined behaves as a folder too.
  entries.sort((a, b) => {
    const af = a.type === 'folder' || hasSubItems(a);
    const bf = b.type === 'folder' || hasSubItems(b);
    if (af !== bf) return af ? -1 : 1;
    return (a.label || a.name).localeCompare(b.label || b.name);
  });
  const out = [];
  for (const e of entries) {
    if (e.type === 'folder') {
      out.push({
        label: e.name,
        icon: 'px-folder',
        submenuPath: e.path,
      });
      continue;
    }
    const app = e.appId ? APPS[e.appId] : null;
    if (app && typeof app.subItems === 'function') {
      // Submenu items come from the registry entry's subItems() at the
      // moment the flyout opens (so lazy data loads on demand).
      out.push({
        label: e.label || e.name,
        icon: e.icon,
        submenuItems: async () => {
          const items = await app.subItems();
          return items.map((it) => ({
            label: it.label,
            icon: it.icon || e.icon,
            activate: it.onClick,
          }));
        },
      });
    } else {
      out.push({
        label: e.label || e.name,
        icon: e.icon,
        activate: () => { if (e.appId) launchApp(e.appId); },
      });
    }
  }
  return out;
}

function hasSubItems(entry) {
  if (!entry.appId) return false;
  const app = APPS[entry.appId];
  return app && typeof app.subItems === 'function';
}

// Submenu pops to the right of the parent row. Appended to document.body
// (NOT to the main menu) because the main menu is `transform`ed for the
// slide animation, which traps `position: fixed` children — submenus
// would render inside the parent's clip rect otherwise.
//
// Accepts either a VFS path (for folders) or a `submenuItems()` getter
// (for registry-defined app subItems like Work/Projects). One level
// deep — v2 can recurse.
let activeSubmenu = null;
function removeSubmenu() {
  if (!activeSubmenu) return;
  const el = activeSubmenu;
  activeSubmenu = null;
  el.classList.remove('open');
  el.classList.add('closing');
  setTimeout(() => el.remove(), 140);
}
async function showSubmenu(parentRow, spec) {
  removeSubmenu();

  const sub = document.createElement('div');
  sub.className = 'cb-start-submenu';

  let items;
  if (spec.submenuPath) {
    items = await buildItems(spec.submenuPath);
  } else if (spec.submenuItems) {
    items = await spec.submenuItems();
  } else {
    items = [];
  }

  for (const it of items) {
    const row = document.createElement('div');
    row.className = 'cb-start-item';
    if (it.icon) {
      const ico = document.createElement('span');
      ico.className = 'cb-start-icon px-icon ' + it.icon;
      row.appendChild(ico);
    }
    const label = document.createElement('span');
    label.className = 'cb-start-label';
    label.textContent = it.label;
    row.appendChild(label);
    row.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      it.activate?.();
    });
    sub.appendChild(row);
  }
  document.body.appendChild(sub);
  activeSubmenu = sub;

  // Position to the right of the parent row, anchored to viewport.
  const parentRect = parentRow.getBoundingClientRect();
  const menuRect = menuEl.getBoundingClientRect();
  sub.style.left = menuRect.right + 'px';
  sub.style.top  = parentRect.top + 'px';
  // Slide-in animation: add .open on next frame so the CSS transition
  // runs from the initial state.
  requestAnimationFrame(() => {
    if (!sub.isConnected) return;
    sub.classList.add('open');
    // Clamp so the submenu doesn't run off-screen on the right.
    const subRect = sub.getBoundingClientRect();
    if (subRect.right > window.innerWidth - 8) {
      sub.style.left = Math.max(8, menuRect.left - subRect.width) + 'px';
    }
  });
}

export function initStartMenu() {
  document.addEventListener('cb-start:toggle', () => {
    openMenu();
  });
  // Meta key (Cmd / Windows) opens the menu on HOLD, not tap. A quick
  // press+release does nothing — required so Cmd+Tab and other quick
  // chords (where macOS may intercept the second key before the
  // browser sees it) don't fire the menu spuriously. Hold for
  // META_HOLD_MS with no other key + no app-switch blur → opens.
  const META_HOLD_MS = 250;
  let metaTimer = null;
  let metaAborted = false;

  function cancelMeta() {
    if (metaTimer) { clearTimeout(metaTimer); metaTimer = null; }
    metaAborted = false;
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Meta') {
      if (metaTimer) return;  // already armed
      metaAborted = false;
      metaTimer = setTimeout(() => {
        metaTimer = null;
        if (metaAborted) return;
        const t = document.activeElement;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        openMenu();
      }, META_HOLD_MS);
      return;
    }
    // Any other key while Meta is armed: chord — disqualify.
    if (metaTimer) metaAborted = true;
  }, true);

  document.addEventListener('keyup', (e) => {
    if (e.key !== 'Meta') return;
    // Released before the hold timer fired → it was a tap, not a hold.
    cancelMeta();
  }, true);

  // App switch (Cmd+Tab) takes focus away — defensively cancel so a
  // stale armed timer doesn't fire on return.
  window.addEventListener('blur', cancelMeta);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelMeta();
  });
}
