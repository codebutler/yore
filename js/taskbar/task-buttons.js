// Task buttons. One button per "open" cb-window — specifically: any
// registered window that is either solo (no group) or is its group's
// lead. Subscribes to TOPIC_WINDOWS_CHANGED and re-renders the strip
// on any add/remove/visibility/activation change.
//
// Click behavior (Windows convention):
//   visible + active  → minimize
//   visible + !active → bring to front (activate)
//   minimized         → restore (and activate)
//
// Minimize / restore go through window.minimizeWindow + dock.restoreWindow
// today (those still belong to dock.js until step 7 swaps them out for
// the WM lifecycle ops and the FLIP morph targets these buttons).

import { listWindows, bringToFront, TOPIC_WINDOWS_CHANGED } from '../window-manager/index.js';
import { on as busOn } from '../bus.js';
import {
  closeWindow,
  minimizeWindow,
  restoreWindow,
  toggleMaximize,
} from '../window-actions.js';
import { wireContextMenuKeyboard } from '../context-menu-keyboard.js';
import { APPS, appPath } from '../app-registry.js';
import { glyphForApp, paintGlyph } from '../icon-glyph.js';
import { isMobile } from '../mobile.js';
import {
  isPinned as isQlPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from './quick-launch.js';

let stripEl = null;

function isLead(win) {
  // Tray-only windows (e.g. Egg) opt out of task buttons —
  // they minimize/restore to/from their tray icon instead.
  if (win.hasAttribute('no-task-button')) return false;
  // Closed windows lose their task button entirely (re-launch via
  // Start / desktop creates a fresh button).
  if (win.dataset.closed) return false;
  const group = win.getAttribute('group');
  return !group || win.hasAttribute('group-lead');
}

function titleFor(win) {
  return win.getAttribute('label') || win.getAttribute('title') || 'Window';
}

// Glyph for a task button. Precedence:
//   1. `data-icon-img` — raster URL for a per-window full-color glyph
//      (Buddies sets it to the buddy's identicon SVG data URI so each
//      IM window's task button carries the buddy's avatar).
//   2. `icon` attribute — px-* class override (Filer uses this when
//      navigating between root/folders; apps with shifting identity
//      over their lifetime use the same hook).
//   3. App-registry launcher glyph for the owning app id.
function glyphForWindow(win) {
  if (win.dataset.iconImg) return { avatarImg: win.dataset.iconImg };
  return win.getAttribute('icon') || glyphForApp(win.getAttribute('app'));
}

function targetIdFor(win) {
  // Stable id for the FLIP morph to point at later. Prefer the explicit
  // dock id (set today by the old dock; will be removed in step 7) and
  // fall back to a generated id stashed on the element.
  if (win.dataset.dockId) return win.dataset.dockId;
  if (!win.dataset.taskId) {
    win.dataset.taskId = 'task-' + (titleFor(win).toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  }
  return win.dataset.taskId;
}

function rebuild() {
  if (!stripEl) return;
  if (isMobile()) return rebuildMobile();
  const wins = listWindows().filter(isLead);
  // Stable order: by insertion (window registry preserves insertion).
  // Future: persist user-ordered preference here.
  const have = new Map();
  for (const btn of stripEl.querySelectorAll('cb-task-button')) {
    have.set(btn.dataset.target, btn);
  }
  const want = new Set();
  for (const win of wins) {
    const id = targetIdFor(win);
    want.add(id);
    let btn = have.get(id);
    if (!btn) {
      btn = document.createElement('cb-task-button');
      btn.dataset.target = id;
      btn.setAttribute('label', titleFor(win));
      // Enter animation: starts at zero width, transitions to natural
      // width on the next frame. CSS owns the actual transition.
      btn.classList.add('entering');
      stripEl.appendChild(btn);
      // setIcon needs the inner glyph span — connectedCallback has run
      // synchronously by this point because we appended above.
      btn.setIcon?.(glyphForWindow(win));
      requestAnimationFrame(() => btn.classList.remove('entering'));
      btn.addEventListener('click', () => clickButton(win));
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openButtonContextMenu(e.clientX, e.clientY, win);
      });
    } else {
      btn.setLabel?.(titleFor(win));
      btn.setIcon?.(glyphForWindow(win));
    }
    // State classes mirror window state so CSS can style:
    //   .pressed   → window is visible+active
    //   .min       → window is minimized
    //   .attention → window has requested attention (pulse animation)
    const minimized = win.classList.contains('minimized');
    const active = win.classList.contains('active');
    btn.classList.toggle('pressed', !minimized && active);
    btn.classList.toggle('min', minimized);
    btn.classList.toggle('attention', win.hasAttribute('attention'));
  }
  for (const [id, btn] of have) {
    if (want.has(id)) continue;
    // Leave animation: shrink to zero width + fade. CSS owns the timing.
    if (btn._leaving) continue;
    btn._leaving = true;
    btn.classList.add('leaving');
    setTimeout(() => btn.remove(), 200);
  }
}

function clickButton(win) {
  const minimized = win.classList.contains('minimized');
  const active = win.classList.contains('active');
  if (minimized) {
    restoreWindow(win);
  } else if (active) {
    minimizeWindow(win);
  } else {
    bringToFront(win);
  }
}

// Right-click on a task button — Close / Minimize / Maximize-Restore.
// Items disabled when the matching titlebar button is opted out.
let ctxUnregister = null;
function closeCtx() {
  if (ctxUnregister) { ctxUnregister(); ctxUnregister = null; }
  document.getElementById('cb-taskbutton-ctx')?.remove();
}
async function openButtonContextMenu(x, y, win) {
  closeCtx();
  const menu = document.createElement('div');
  menu.id = 'cb-taskbutton-ctx';
  menu.className = 'cb-context-menu';

  const minimized = win.classList.contains('minimized');
  const maximized = win.classList.contains('maximized');
  const canMin = !win.hasAttribute('no-minimize');
  const canMax = !win.hasAttribute('no-maximize');
  const canClose = !win.hasAttribute('no-close');

  // Pin/Unpin row — only when the window's owning app has a canonical
  // .app path under /Apps (shell apps like PC and visual kinds skip).
  const appId = win.getAttribute('app');
  const pinTarget = appId ? appPath(appId) : null;
  const pinned = pinTarget ? await isQlPinned(pinTarget) : false;

  function item(label, onClick, disabled) {
    const el = document.createElement('div');
    el.className = 'cb-context-menu-item';
    if (disabled) el.classList.add('is-disabled');
    el.textContent = label;
    if (!disabled) {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeCtx();
        onClick();
      });
    }
    return el;
  }

  const restoreLabel = maximized ? 'Restore' : 'Restore window';
  const restoreItem = item(
    minimized ? 'Restore' : restoreLabel,
    () => { if (minimized) restoreWindow(win); else bringToFront(win); },
    !minimized && !maximized && win.classList.contains('active'),
  );
  const minimizeItem = item('Minimize', () => minimizeWindow(win), !canMin || minimized);
  const maximizeItem = item(maximized ? 'Unmaximize' : 'Maximize', () => toggleMaximize(win), !canMax);
  const closeItem = item('Close', () => closeWindow(win), !canClose);

  menu.appendChild(restoreItem);
  menu.appendChild(minimizeItem);
  menu.appendChild(maximizeItem);
  if (pinTarget) {
    const sepPin = document.createElement('div');
    sepPin.className = 'cb-context-menu-separator';
    menu.appendChild(sepPin);
    const pinItem = item(
      pinned ? 'Unpin from Taskbar' : 'Pin to Taskbar',
      async () => {
        if (pinned) {
          const pinPath = await findPinByTarget(pinTarget);
          if (pinPath) unpinFromQuickLaunch(pinPath);
        } else {
          const entry = APPS[appId];
          pinToQuickLaunch({
            name: entry?.label || appId,
            target: pinTarget,
            icon: entry?.icon || null,
          });
        }
      },
      false,
    );
    menu.appendChild(pinItem);
  }
  const sep = document.createElement('div');
  sep.className = 'cb-context-menu-separator';
  menu.appendChild(sep);
  menu.appendChild(closeItem);

  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  // Position above the click point so the menu doesn't overlap the bar.
  menu.style.top  = Math.max(8, y - rect.height - 4) + 'px';

  const kbItems = [restoreItem, minimizeItem, maximizeItem, closeItem]
    .filter((el) => !el.classList.contains('is-disabled'))
    .map((el) => ({
      el,
      label: el.textContent,
      activate: () => el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
    }));
  ctxUnregister = wireContextMenuKeyboard(menu, kbItems, closeCtx);

  setTimeout(() => {
    function onOutside(ev) {
      if (menu.contains(ev.target)) return;
      closeCtx();
      document.removeEventListener('pointerdown', onOutside, true);
    }
    document.addEventListener('pointerdown', onOutside, true);
  }, 0);
}

// ── Mobile switcher ──────────────────────────────────────────────────
//
// On mobile the per-window task buttons collapse into one "switcher"
// button reflecting the active window. Tapping it drops a drawer down
// from the bar that lists every open lead window with a tap-to-activate
// row + per-row close. There's no per-window-button enter/leave
// animation here — the drawer rebuilds wholesale on every change.

let switcherBtn = null;
let drawerEl = null;
let drawerOpen = false;
let drawerOutsideHandler = null;

function activeWindow(wins) {
  return wins.find((w) => w.classList.contains('active') && !w.classList.contains('minimized'))
      || wins.find((w) => !w.classList.contains('minimized'))
      || wins[0]
      || null;
}

function rebuildMobile() {
  const wins = listWindows().filter(isLead);
  ensureSwitcherButton();
  paintSwitcher(activeWindow(wins));
  if (drawerOpen) renderDrawerRows(wins);
}

function ensureSwitcherButton() {
  if (switcherBtn && switcherBtn.isConnected) return;
  stripEl.replaceChildren();
  switcherBtn = document.createElement('cb-task-button');
  switcherBtn.classList.add('switcher');
  switcherBtn.addEventListener('click', toggleDrawer);
  stripEl.appendChild(switcherBtn);
}

function paintSwitcher(win) {
  if (!switcherBtn) return;
  if (win) {
    switcherBtn.setLabel?.(titleFor(win));
    switcherBtn.setIcon?.(glyphForWindow(win));
    switcherBtn.classList.remove('empty');
  } else {
    switcherBtn.setLabel?.('—');
    switcherBtn.setIcon?.(null);
    switcherBtn.classList.add('empty');
  }
  switcherBtn.classList.toggle('pressed', drawerOpen);
}

function toggleDrawer() {
  if (drawerOpen) closeDrawer();
  else openDrawer();
}

function openDrawer() {
  if (drawerOpen) return;
  if (!drawerEl) {
    drawerEl = document.createElement('div');
    drawerEl.className = 'cb-switcher-drawer';
    document.querySelector('cb-taskbar')?.appendChild(drawerEl);
  }
  drawerOpen = true;
  renderDrawerRows(listWindows().filter(isLead));
  drawerEl.classList.add('open');
  switcherBtn?.classList.add('pressed');
  // Close on any outside tap. Capture phase so listeners inside the
  // drawer can stopPropagation if they need to.
  drawerOutsideHandler = (e) => {
    if (drawerEl?.contains(e.target)) return;
    if (switcherBtn?.contains(e.target)) return;
    closeDrawer();
  };
  setTimeout(() => document.addEventListener('pointerdown', drawerOutsideHandler, true), 0);
}

function closeDrawer() {
  if (!drawerOpen) return;
  drawerOpen = false;
  drawerEl?.classList.remove('open');
  switcherBtn?.classList.remove('pressed');
  if (drawerOutsideHandler) {
    document.removeEventListener('pointerdown', drawerOutsideHandler, true);
    drawerOutsideHandler = null;
  }
}

function renderDrawerRows(wins) {
  if (!drawerEl) return;
  // Closing the last window from inside the drawer should dismiss the
  // popup rather than leaving an "empty" panel hanging open.
  if (!wins.length && drawerOpen) {
    closeDrawer();
    return;
  }
  drawerEl.replaceChildren();
  if (!wins.length) {
    const empty = document.createElement('div');
    empty.className = 'cb-switcher-empty';
    empty.textContent = 'No open windows';
    drawerEl.appendChild(empty);
    return;
  }
  for (const win of wins) {
    const row = document.createElement('div');
    row.className = 'cb-switcher-row';
    const minimized = win.classList.contains('minimized');
    if (win.classList.contains('active') && !minimized) row.classList.add('active');
    if (minimized) row.classList.add('min');
    const glyph = document.createElement('span');
    glyph.className = 'cb-switcher-glyph';
    paintGlyph(glyph, glyphForWindow(win));
    const label = document.createElement('span');
    label.className = 'cb-switcher-label';
    label.textContent = titleFor(win);
    const close = document.createElement('button');
    close.className = 'cb-switcher-close';
    close.type = 'button';
    close.setAttribute('aria-label', 'Close ' + titleFor(win));
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      // Fade + collapse the row before closing the underlying window so
      // the drawer doesn't snap. The next TOPIC_WINDOWS_CHANGED rebuild
      // refreshes the drawer with the row already gone.
      row.classList.add('leaving');
      setTimeout(() => closeWindow(win), 180);
    });
    row.addEventListener('click', () => {
      if (win.classList.contains('minimized')) restoreWindow(win);
      else bringToFront(win);
      closeDrawer();
    });
    row.appendChild(glyph);
    row.appendChild(label);
    row.appendChild(close);
    drawerEl.appendChild(row);
  }
}

export function initTaskButtons() {
  stripEl = document.querySelector('.cb-tasks');
  if (!stripEl) return;
  busOn(TOPIC_WINDOWS_CHANGED, rebuild);
  // Live attribute changes (Filer setting `label` / `icon` per folder,
  // Notes retitling on rename, etc.) don't go through TOPIC_WINDOWS_CHANGED,
  // so observe label/icon attribute mutations across the tree and
  // resync the strip when they fire on any cb-window.
  const obs = new MutationObserver((records) => {
    for (const r of records) {
      const t = /** @type {Element | null} */ (r.target);
      if (t?.tagName === 'CB-WINDOW') { rebuild(); return; }
    }
  });
  obs.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ['label', 'icon', 'data-icon-img', 'attention'],
  });
  rebuild();
}
