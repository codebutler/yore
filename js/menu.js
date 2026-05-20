// System-level menu primitive.
//
// One module owns all stamped flat/nested menus in the app: desktop
// right-click, file/folder context menus, task-button right-click,
// tray-icon right-click, future app menus. Apps describe their menu
// as data; this module builds the DOM and wires:
//   - Submenus (lazy items, hover-to-open with TRIANGLE TRICK so a
//     diagonal cursor toward an open flyout doesn't yank away)
//   - Keyboard nav (up/down/enter/escape/typeahead) via
//     context-menu-keyboard.js
//   - Click-outside-to-close
//   - Viewport clamping (flip up/left when near an edge)
//
// API:
//   openMenu({ x, y, items, className?, onClose? })
//     items: [{
//       label, icon?, action?, items?,
//       current?, disabled?, separator?, header?,
//     }]
//     `items` may be an array OR an async function returning an array
//     (lazy submenus). A row with `items` becomes a submenu parent.
//   closeAllMenus()
//
// For custom-chrome menus (e.g. the start menu's sidebar + slide
// animation) use menu-triangle.js + context-menu-keyboard.js directly —
// don't try to shoehorn those into openMenu.

import { wireContextMenuKeyboard } from './context-menu-keyboard.js';
import { beginSafeZone, endSafeZone, safeOpen, cancelPending } from './menu-triangle.js';

// Grace period after a menu opens before hover-to-open fires on a
// submenu parent. Prevents the cursor's initial position from
// instantly flashing a submenu out.
const HOVER_OPEN_DELAY_MS = 200;

// Stack of open menu controllers — index 0 is the root, deeper entries
// are flyouts. Closing index N also closes everything deeper.
const stack = [];

function teardown(ctrl) {
  if (!ctrl) return;
  ctrl.unregisterKb?.();
  if (ctrl.outsideListener) {
    document.removeEventListener('pointerdown', ctrl.outsideListener, true);
    ctrl.outsideListener = null;
  }
  ctrl.parentRow?.classList.remove('is-open');
  // Animate closed: flip to .closing (CSS fades + scales) then drop
  // from the DOM after the transition. The element is detached from
  // the stack synchronously so subsequent menu opens can't see it.
  const el = ctrl.el;
  ctrl.el = null;
  if (el) {
    el.classList.remove('open');
    el.classList.add('closing');
    setTimeout(() => el.remove(), 120);
  }
  // Safe zone is global — clearing whenever a flyout closes is fine
  // because the zone is only meaningful while the most-recent flyout
  // is open.
  endSafeZone();
}

function closeFrom(depth) {
  while (stack.length > depth) {
    const ctrl = stack.pop();
    teardown(ctrl);
    ctrl.onClose?.();
  }
}

export function closeAllMenus() { closeFrom(0); }

// ── DOM stamping ─────────────────────────────────────────────────────

function buildRow(it, ctrl) {
  if (it.separator) {
    const el = document.createElement('div');
    el.className = 'cb-context-menu-separator';
    return { el, kb: null };
  }
  if (it.header) {
    const el = document.createElement('div');
    el.className = 'cb-context-menu-header';
    el.textContent = it.header;
    return { el, kb: null };
  }

  const el = document.createElement('div');
  el.className = 'cb-context-menu-item';
  if (it.disabled) el.classList.add('is-disabled');
  if (it.current)  el.classList.add('is-current');
  // Opt-in right-aligned indicators. `indicator: 'radio'` for mutually-
  // exclusive picks, `'check'` for independent toggles. `current` still
  // marks the on state; the class drives the visual.
  if (it.indicator === 'radio') el.classList.add('has-radio');
  if (it.indicator === 'check') el.classList.add('has-check');
  const hasSub = !!it.items;
  if (hasSub) el.classList.add('has-submenu');

  if (it.icon) {
    const ico = document.createElement('span');
    ico.className = 'cb-context-menu-icon px-icon ' + it.icon;
    el.appendChild(ico);
  }
  const labelEl = document.createElement('span');
  labelEl.className = 'cb-context-menu-label';
  labelEl.textContent = it.label;
  // Optional inline CSS for the label, e.g. cb-select's font-family
  // picker uses this so each option previews in its own typeface.
  if (it.labelStyle) labelEl.setAttribute('style', it.labelStyle);
  el.appendChild(labelEl);
  if (hasSub) {
    const arrow = document.createElement('span');
    arrow.className = 'cb-context-menu-arrow';
    arrow.textContent = '▸';
    el.appendChild(arrow);
  }

  function openMyChildren(cursor) {
    // Resolve lazy items, then open the flyout under THIS ctrl + row.
    const itemsRaw = typeof it.items === 'function' ? it.items() : it.items;
    Promise.resolve(itemsRaw).then((items) => {
      // Re-check: ctrl might have been torn down while items resolved.
      if (!ctrl.el?.isConnected) return;
      openMenuInternal({
        items,
        className: ctrl.className,
        attachTo: { parentRow: el, parentMenu: ctrl.el },
        depth: ctrl.depth + 1,
        cursor,
      });
    });
  }

  if (it.disabled) {
    return { el, kb: null };
  }

  if (hasSub) {
    el.addEventListener('pointerenter', (e) => {
      if (performance.now() - ctrl.openedAt < HOVER_OPEN_DELAY_MS) return;
      safeOpen(e.clientX, e.clientY, () => {
        openMyChildren({ x: e.clientX, y: e.clientY });
      });
    });
    el.addEventListener('pointerleave', cancelPending);
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      cancelPending();
      openMyChildren({ x: e.clientX, y: e.clientY });
    });
  } else {
    // Hovering a leaf row → close any open sibling flyout, but defer
    // through the safe zone so the cursor sweep toward an open submenu
    // doesn't immediately preempt it.
    el.addEventListener('pointerenter', (e) => {
      safeOpen(e.clientX, e.clientY, () => closeFrom(ctrl.depth + 1));
    });
    el.addEventListener('pointerleave', cancelPending);
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeAllMenus();
      try { it.action?.(); } catch (err) { console.error('[menu] action threw:', err); }
    });
  }

  const kb = {
    el,
    label: it.label,
    activate: hasSub
      // Return false so the keyboard helper doesn't auto-close the parent.
      ? () => { openMyChildren(null); return false; }
      : () => { it.action?.(); },
    expand: hasSub ? () => openMyChildren(null) : null,
  };
  return { el, kb };
}

/**
 * @param {{ x?: any, y?: any, items: any, className?: any, attachTo?: any, depth?: number, cursor?: any, onClose?: any }} opts
 */
function openMenuInternal({ x, y, items, className, attachTo, depth = 0, cursor, onClose }) {
  // Close any flyouts at this depth or deeper before adding ours.
  closeFrom(depth);

  const el = document.createElement('div');
  el.className = 'cb-context-menu' + (className ? ' ' + className : '');
  const ctrl = {
    el,
    className,
    depth,
    openedAt: performance.now(),
    onClose,
  };
  stack.push(ctrl);

  const kbItems = [];
  for (const it of items) {
    const { el: rowEl, kb } = buildRow(it, ctrl);
    el.appendChild(rowEl);
    if (kb) kbItems.push(kb);
  }

  document.body.appendChild(el);

  // Position — anchored to (x, y) for roots, to the parent row for flyouts.
  if (attachTo) {
    const parentRect = attachTo.parentMenu.getBoundingClientRect();
    const rowRect = attachTo.parentRow.getBoundingClientRect();
    el.style.left = parentRect.right + 'px';
    el.style.top  = rowRect.top + 'px';
    const r = el.getBoundingClientRect();
    let side = 'right';
    if (r.right > window.innerWidth - 8) {
      el.style.left = Math.max(8, parentRect.left - r.width) + 'px';
      side = 'left';
    }
    if (r.bottom > window.innerHeight - 8) {
      el.style.top = Math.max(8, window.innerHeight - r.height - 8) + 'px';
    }
    attachTo.parentRow.classList.add('is-open');
    ctrl.parentRow = attachTo.parentRow;
    if (cursor) beginSafeZone({ submenuEl: el, parentMenuEl: attachTo.parentMenu, cursorX: cursor.x, cursorY: cursor.y, side });
  } else {
    el.style.left = x + 'px';
    el.style.top  = y + 'px';
    const r = el.getBoundingClientRect();
    if (x + r.width  + 8 > window.innerWidth)  el.style.left = Math.max(8, x - r.width)  + 'px';
    if (y + r.height + 8 > window.innerHeight) el.style.top  = Math.max(8, y - r.height) + 'px';
  }

  // Trigger the open animation on the next frame so the transition runs
  // from the pre-mount transform/opacity state.
  requestAnimationFrame(() => el.classList.add('open'));

  // Keyboard. ArrowLeft on a flyout collapses just it; on the root it
  // does nothing (the parent's handler resumes through the stack).
  ctrl.unregisterKb = wireContextMenuKeyboard(
    el,
    kbItems,
    () => closeFrom(depth),
    { onLeft: depth > 0 ? () => closeFrom(depth) : null },
  );

  // One outside-click listener per stack — registered on the root.
  if (depth === 0) {
    setTimeout(() => {
      const onOutside = (ev) => {
        for (const c of stack) if (c.el.contains(ev.target)) return;
        closeAllMenus();
      };
      ctrl.outsideListener = onOutside;
      document.addEventListener('pointerdown', onOutside, true);
    }, 0);
  }

  return ctrl;
}

/**
 * @param {{ x: any, y: any, items: any, className?: any, onClose?: any }} opts
 */
export function openMenu({ x, y, items, className, onClose }) {
  return openMenuInternal({ x, y, items, className, onClose });
}
