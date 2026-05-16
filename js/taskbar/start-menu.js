// Start menu — reads /Apps from the VFS and renders an anchored
// modal above the start button. Folders (e.g. /Apps/Games) become
// nested submenus.
//
// Keyboard nav uses context-menu-keyboard.js (the same helper desktop-menu
// uses), giving us arrows / Enter / Esc / type-to-jump for free.

import { list as vfsList } from '../vfs/index.js';
import { APPS, launchApp } from '../app-registry.js';
import { wireContextMenuKeyboard } from '../context-menu-keyboard.js';
import { beginSafeZone, endSafeZone, safeOpen, cancelPending } from '../menu-triangle.js';
import { lockScreen } from '../screensaver-orchestrator.js';
import { onMetaTap } from '../meta-tracker.js';
import { setupScramble } from '../apps/scramble/index.js';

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

  // Win2k-style vertical sidebar on the left. Text reads bottom-to-top
  // (rotated -90deg). Clicking the text scrambles its glyphs — the
  // codebutler watermark effect, repurposed.
  const sidebar = document.createElement('div');
  sidebar.className = 'cb-start-sidebar';
  const sidebarText = document.createElement('span');
  sidebarText.className = 'cb-start-sidebar-text';
  sidebarText.textContent = 'codebutler';
  sidebar.appendChild(sidebarText);
  menuEl.appendChild(sidebar);

  // Items go in their own column so the sidebar stays a fixed strip.
  const list = document.createElement('div');
  list.className = 'cb-start-list';
  menuEl.appendChild(list);

  const items = await buildItems('/Apps');
  // Append static "shell" items at the bottom of the menu — PC (file
  // browser launcher), Settings flyout (sourced from /System/Settings),
  // and Lock Screen. These are OS chrome, not VFS-listed apps.
  items.push({ separator: true });
  items.push({
    label: 'PC',
    icon: 'px-computer',
    activate: () => launchApp('filer'),
  });
  items.push({
    label: 'Settings',
    icon: 'px-settings-cog',
    submenuPath: '/System/Settings',
  });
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
      list.appendChild(sep);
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
      // Hover to open — gated by the shared "triangle trick" safe zone
      // so a diagonal cursor heading for an open flyout doesn't yank
      // away when it passes over a sibling row.
      row.addEventListener('pointerenter', (e) => {
        safeOpen(e.clientX, e.clientY, () => showSubmenu(row, it, { x: e.clientX, y: e.clientY }));
      });
      row.addEventListener('pointerleave', cancelPending);
      row.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        cancelPending();
        showSubmenu(row, it, { x: e.clientX, y: e.clientY });
      });
    } else {
      // Hovering a leaf item dismisses any open submenu — but respect
      // the triangle safe zone so passing over a leaf en route to the
      // open flyout doesn't dismiss it.
      row.addEventListener('pointerenter', (e) => {
        safeOpen(e.clientX, e.clientY, removeSubmenu);
      });
      row.addEventListener('pointerleave', cancelPending);
      row.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        it.activate();
      });
    }
    list.appendChild(row);
    const isFolderItem = !!(it.submenuPath || it.submenuItems);
    kbItems.push({
      el: row,
      label: it.label,
      activate: () => {
        if (isFolderItem) showSubmenu(row, it);
        else it.activate();
      },
      // ArrowRight on a folder pops its submenu (without closing the
      // parent). Leaf items have no expand.
      expand: isFolderItem ? () => showSubmenu(row, it) : null,
    });
  }

  document.body.appendChild(menuEl);
  setupScramble(sidebarText);
  // Fire the scramble each time the menu opens — purely cosmetic.
  sidebarText.click();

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
let activeSubmenuUnregister = null;
function removeSubmenu() {
  if (!activeSubmenu) return;
  if (activeSubmenuUnregister) { activeSubmenuUnregister(); activeSubmenuUnregister = null; }
  const el = activeSubmenu;
  activeSubmenu = null;
  endSafeZone();
  el.classList.remove('open');
  el.classList.add('closing');
  setTimeout(() => el.remove(), 140);
}
async function showSubmenu(parentRow, spec, cursor = null) {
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

  const subKbItems = [];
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
    subKbItems.push({
      el: row,
      label: it.label,
      // Enter/click on a submenu item closes the whole start menu and
      // runs the action — same as the pointerdown handler above.
      activate: () => { closeMenu(); it.activate?.(); },
    });
  }
  document.body.appendChild(sub);
  activeSubmenu = sub;
  // ArrowLeft collapses back to the parent menu; Escape on the submenu
  // also closes just the submenu (parent's handler resumes via the
  // pushHandler stack once this one unregisters).
  activeSubmenuUnregister = wireContextMenuKeyboard(sub, subKbItems, removeSubmenu, { onLeft: removeSubmenu });

  // Position to the right of the parent row, anchored to viewport.
  const parentRect = parentRow.getBoundingClientRect();
  const menuRect = menuEl.getBoundingClientRect();
  sub.style.left = menuRect.right + 'px';
  sub.style.top  = parentRect.top + 'px';
  // Slide-in animation: add .open on next frame so the CSS transition
  // runs from the initial state. Also arm the triangle safe-zone using
  // the submenu's final clamped rect.
  requestAnimationFrame(() => {
    if (!sub.isConnected) return;
    sub.classList.add('open');
    let side = 'right';
    const subRect = sub.getBoundingClientRect();
    if (subRect.right > window.innerWidth - 8) {
      sub.style.left = Math.max(8, menuRect.left - subRect.width) + 'px';
      side = 'left';
    }
    if (cursor) {
      beginSafeZone({ submenuEl: sub, cursorX: cursor.x, cursorY: cursor.y, side });
    }
  });
}

export function initStartMenu() {
  document.addEventListener('cb-start:toggle', () => {
    openMenu();
  });
  // Meta tap (Cmd / Win) is the primary shortcut. Best-effort chord
  // detection in js/meta-tracker.js — registers before keyboard.js's
  // broker so it sees every chord key. Cmd+Tab on macOS is the hard
  // case: the OS intercepts the Tab key entirely (neither keydown nor
  // keyup reach the browser), and blur timing can race. If a tap
  // false-fires on you, use Ctrl+Esc instead — guaranteed-correct.
  onMetaTap(openMenu);

  // Ctrl+Esc — the original Win95 Start shortcut. Unambiguous, no
  // chord-detection needed. Always works.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const t = document.activeElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    e.preventDefault();
    openMenu();
  });
}
