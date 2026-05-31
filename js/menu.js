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
//
// CSS — all `.cb-context-menu*` rules are injected globally at module-load
// via emotion's injectGlobal (no `.css` file). The class names are
// preserved so external callers that compose with the menu chrome
// (run-dialog's autocomplete popup re-uses `.cb-context-menu` /
// `.cb-context-menu-item` / `.is-highlighted`) keep matching.

import { wireContextMenuKeyboard } from "./context-menu-keyboard.js";
import { beginSafeZone, endSafeZone, safeOpen, cancelPending } from "./menu-triangle.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// ── Global menu CSS ──────────────────────────────────────────────────
// Verbatim port of the former css/cb-menu.css. Menus mount into
// document.body so the rules need to live in the document head, not in
// any shadow root.
injectGlobalCss(`
/* Generic context menu — used everywhere a menu pops up: desktop
   right-click, Filer file menus, taskbar task-button menus, tray-icon
   menus, app-toolbar dropdowns. Opens with a brief scale + fade so the
   menu grows from its anchor (transform-origin: top left matches the
   menu's positioned corner — for right-/bottom-flipped menus the origin
   is still that corner, which is the click point after the flip). */
.cb-context-menu {
  position: fixed;
  /* Above any cb-dialog backdrop (100000) and the run-dialog (100001)
     so menus opened from inside a custom dialog (e.g. cb-select in
     Butler's old Settings, future picker dialogs) render in front of
     the dialog instead of being hidden behind its backdrop. */
  z-index: 110000;
  min-width: 120px;
  border: 1px solid rgb(var(--c-accent) / 0.55);
  background: var(--bg-window);
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
  font-family: 'VT323', monospace;
  font-size: 14px;
  transform-origin: top left;
  transform: scale(0.94);
  opacity: 0;
  transition: transform 100ms ease-out, opacity 100ms ease-out;
}
.cb-context-menu.open    { transform: scale(1);    opacity: 1; }
.cb-context-menu.closing { transform: scale(0.94); opacity: 0; pointer-events: none; }
.cb-context-menu-header {
  padding: 4px 10px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.4);
  font-size: 11px;
  letter-spacing: 0.05em;
  color: rgb(var(--c-fg) / 0.55);
}
.cb-context-menu-header:not(:first-child) {
  border-top: 1px solid rgb(var(--c-accent) / 0.4);
}
.cb-context-menu-item {
  padding: 6px 10px;
  cursor: var(--cursor-pointer);
  color: rgb(var(--c-fg) / 0.85);
}
.cb-context-menu-item:hover { background: rgb(var(--c-accent) / 0.1); }
/* While a submenu is open and the user is sweeping the cursor toward
   it, suppress the :hover highlight on sibling rows so the row under
   the cursor doesn't visually flash. The open submenu-parent row
   (.is-open) and the keyboard-highlighted row (.is-highlighted) keep
   their explicit states. */
.cb-context-menu.safe-zone-active .cb-context-menu-item:not(.is-open):not(.is-highlighted):hover {
  background: transparent;
}
.cb-context-menu-item.is-current { background: rgb(var(--c-accent) / 0.18); }
.cb-context-menu-item.is-current::after {
  content: '';
  display: inline-block;
  width: 0.9em;
  height: 0.9em;
  margin-left: 6px;
  vertical-align: -0.125em;
  background-color: currentColor;
  mask: url(img/icons/pixelarticons/check.svg) center/contain no-repeat;
  -webkit-mask: url(img/icons/pixelarticons/check.svg) center/contain no-repeat;
  opacity: 0.7;
}
/* Opt-in indicator variants: right-aligned radio circle / check box.
   Items with these classes lay the label + indicator in a flex row so
   the indicator hugs the right edge regardless of label length. */
.cb-context-menu-item.has-radio,
.cb-context-menu-item.has-check {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: transparent; /* drop the .is-current row tint — indicator carries the state */
}
.cb-context-menu-item.has-radio::after,
.cb-context-menu-item.has-check::after {
  content: '';
  margin-left: 0;
  width: 0.9em;
  height: 0.9em;
  background-color: currentColor;
  opacity: 0.7;
}
.cb-context-menu-item.has-radio::after {
  mask: url(img/icons/pixelarticons/circle.svg) center/contain no-repeat;
  -webkit-mask: url(img/icons/pixelarticons/circle.svg) center/contain no-repeat;
  opacity: 0.35;
}
.cb-context-menu-item.has-radio.is-current::after {
  mask: url(img/icons/pc/radio-on.svg) center/contain no-repeat;
  -webkit-mask: url(img/icons/pc/radio-on.svg) center/contain no-repeat;
  opacity: 1;
}
.cb-context-menu-item.has-check::after {
  mask: url(img/icons/pixelarticons/checkbox.svg) center/contain no-repeat;
  -webkit-mask: url(img/icons/pixelarticons/checkbox.svg) center/contain no-repeat;
  opacity: 0.45;
}
.cb-context-menu-item.has-check.is-current::after {
  mask: url(img/icons/pixelarticons/checkbox-on.svg) center/contain no-repeat;
  -webkit-mask: url(img/icons/pixelarticons/checkbox-on.svg) center/contain no-repeat;
  opacity: 1;
}
.cb-context-menu-item.is-highlighted {
  background: rgb(var(--c-accent) / 0.32);
  outline: 1px solid rgb(var(--c-accent) / 0.7);
  outline-offset: -1px;
}
.cb-context-menu-item.is-disabled {
  cursor: var(--cursor-default);
  color: rgb(var(--c-fg) / 0.35);
  pointer-events: none;
}
.cb-context-menu-separator {
  height: 1px;
  margin: 2px 0;
  background: rgb(var(--c-accent) / 0.35);
}
/* Submenu-parent rows: chevron pinned to the right edge, plus a held
   "open" state while the flyout is visible. */
.cb-context-menu-item.has-submenu {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.cb-context-menu-item.has-submenu.is-open {
  background: rgb(var(--c-accent) / 0.18);
}
.cb-context-menu-arrow {
  opacity: 0.7;
  font-size: 0.9em;
}
/* Rows with an icon use a 3-column inline layout (icon + label + arrow). */
.cb-context-menu-icon {
  width: 14px;
  height: 14px;
  margin-right: 6px;
  vertical-align: -0.18em;
  flex: 0 0 auto;
}
.cb-context-menu-label {
  flex: 1 1 auto;
}
`);

// Grace period after a menu opens before hover-to-open fires on a
// submenu parent. Prevents the cursor's initial position from
// instantly flashing a submenu out.
const HOVER_OPEN_DELAY_MS = 200;
// Min gap between any menu edge and the viewport edge — keeps menus
// from sitting flush against the screen sides after a flip clamp.
const EDGE_MARGIN = 8;

// Stack of open menu controllers — index 0 is the root, deeper entries
// are flyouts. Closing index N also closes everything deeper.
const stack = [];

function teardown(ctrl) {
  if (!ctrl) return;
  ctrl.unregisterKb?.();
  if (ctrl.outsideListener) {
    document.removeEventListener("pointerdown", ctrl.outsideListener, true);
    ctrl.outsideListener = null;
  }
  ctrl.parentRow?.classList.remove("is-open");
  // Animate closed: flip to .closing (CSS fades + scales) then drop
  // from the DOM after the transition. The element is detached from
  // the stack synchronously so subsequent menu opens can't see it.
  const el = ctrl.el;
  ctrl.el = null;
  if (el) {
    el.classList.remove("open");
    el.classList.add("closing");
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

export function closeAllMenus() {
  closeFrom(0);
}

// ── DOM stamping ─────────────────────────────────────────────────────

function buildRow(it, ctrl) {
  if (it.separator) {
    const el = document.createElement("div");
    el.className = "cb-context-menu-separator";
    return { el, kb: null };
  }
  if (it.header) {
    const el = document.createElement("div");
    el.className = "cb-context-menu-header";
    el.textContent = it.header;
    return { el, kb: null };
  }

  const el = document.createElement("div");
  el.className = "cb-context-menu-item";
  if (it.disabled) el.classList.add("is-disabled");
  if (it.current) el.classList.add("is-current");
  // Opt-in right-aligned indicators. `indicator: 'radio'` for mutually-
  // exclusive picks, `'check'` for independent toggles. `current` still
  // marks the on state; the class drives the visual.
  if (it.indicator === "radio") el.classList.add("has-radio");
  if (it.indicator === "check") el.classList.add("has-check");
  const hasSub = !!it.items;
  if (hasSub) el.classList.add("has-submenu");

  if (it.icon) {
    const ico = document.createElement("span");
    ico.className = "cb-context-menu-icon px-icon " + it.icon;
    el.appendChild(ico);
  }
  const labelEl = document.createElement("span");
  labelEl.className = "cb-context-menu-label";
  labelEl.textContent = it.label;
  // Optional inline CSS for the label, e.g. cb-select's font-family
  // picker uses this so each option previews in its own typeface.
  if (it.labelStyle) labelEl.setAttribute("style", it.labelStyle);
  el.appendChild(labelEl);
  if (hasSub) {
    const arrow = document.createElement("span");
    arrow.className = "cb-context-menu-arrow";
    arrow.textContent = "▸";
    el.appendChild(arrow);
  }

  function openMyChildren(cursor) {
    // Resolve lazy items, then open the flyout under THIS ctrl + row.
    const itemsRaw = typeof it.items === "function" ? it.items() : it.items;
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
    el.addEventListener("pointerenter", (e) => {
      if (performance.now() - ctrl.openedAt < HOVER_OPEN_DELAY_MS) return;
      safeOpen(e.clientX, e.clientY, () => {
        openMyChildren({ x: e.clientX, y: e.clientY });
      });
    });
    el.addEventListener("pointerleave", cancelPending);
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      cancelPending();
      openMyChildren({ x: e.clientX, y: e.clientY });
    });
  } else {
    // Hovering a leaf row → close any open sibling flyout, but defer
    // through the safe zone so the cursor sweep toward an open submenu
    // doesn't immediately preempt it.
    el.addEventListener("pointerenter", (e) => {
      safeOpen(e.clientX, e.clientY, () => closeFrom(ctrl.depth + 1));
    });
    el.addEventListener("pointerleave", cancelPending);
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeAllMenus();
      try {
        it.action?.();
      } catch (err) {
        console.error("[menu] action threw:", err);
      }
    });
  }

  const kb = {
    el,
    label: it.label,
    activate: hasSub
      ? // Return false so the keyboard helper doesn't auto-close the parent.
        () => {
          openMyChildren(null);
          return false;
        }
      : () => {
          it.action?.();
        },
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

  const el = document.createElement("div");
  el.className = "cb-context-menu" + (className ? " " + className : "");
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
  // Use offsetWidth / offsetHeight for size (layout-based, transform-free) —
  // the menu starts at scale(0.94) so getBoundingClientRect would give us
  // the pre-animation size and clamp against the wrong edge.
  const menuW = el.offsetWidth;
  const menuH = el.offsetHeight;
  if (attachTo) {
    const parentRect = attachTo.parentMenu.getBoundingClientRect();
    const rowRect = attachTo.parentRow.getBoundingClientRect();
    let left = parentRect.right;
    let top = rowRect.top;
    let side = "right";
    if (left + menuW + EDGE_MARGIN > window.innerWidth) {
      left = Math.max(EDGE_MARGIN, parentRect.left - menuW);
      side = "left";
    }
    if (top + menuH + EDGE_MARGIN > window.innerHeight) {
      top = Math.max(EDGE_MARGIN, window.innerHeight - menuH - EDGE_MARGIN);
    }
    el.style.left = left + "px";
    el.style.top = top + "px";
    attachTo.parentRow.classList.add("is-open");
    ctrl.parentRow = attachTo.parentRow;
    if (cursor)
      beginSafeZone({
        submenuEl: el,
        parentMenuEl: attachTo.parentMenu,
        cursorX: cursor.x,
        cursorY: cursor.y,
        side,
      });
  } else {
    let left = x;
    let top = y;
    if (left + menuW + EDGE_MARGIN > window.innerWidth) {
      left = Math.max(EDGE_MARGIN, x - menuW);
    }
    if (top + menuH + EDGE_MARGIN > window.innerHeight) {
      // Pick the side with more room. When neither side fits, take the
      // bigger one and clamp max-height so the menu scrolls instead of
      // overflowing past the viewport edge.
      const spaceAbove = y - EDGE_MARGIN;
      const spaceBelow = window.innerHeight - y - EDGE_MARGIN;
      if (spaceAbove >= spaceBelow) {
        if (menuH <= spaceAbove) {
          top = y - menuH;
        } else {
          top = EDGE_MARGIN;
          el.style.maxHeight = spaceAbove + "px";
          el.style.overflowY = "auto";
        }
      } else if (menuH > spaceBelow) {
        el.style.maxHeight = spaceBelow + "px";
        el.style.overflowY = "auto";
      }
    }
    el.style.left = left + "px";
    el.style.top = top + "px";
  }

  // Final clamp — flips above can leave the menu's far edge flush
  // against the viewport (e.g. when the click happens at the very edge).
  // Pull it back so every menu sits at least EDGE_MARGIN from each side.
  // Re-read post-clamp height (max-height may have shrunk it).
  {
    const finalW = el.offsetWidth;
    const finalH = el.offsetHeight;
    let left = parseFloat(el.style.left);
    let top = parseFloat(el.style.top);
    if (left + finalW > window.innerWidth - EDGE_MARGIN) {
      left = Math.max(EDGE_MARGIN, window.innerWidth - finalW - EDGE_MARGIN);
    }
    if (left < EDGE_MARGIN) left = EDGE_MARGIN;
    if (top + finalH > window.innerHeight - EDGE_MARGIN) {
      top = Math.max(EDGE_MARGIN, window.innerHeight - finalH - EDGE_MARGIN);
    }
    if (top < EDGE_MARGIN) top = EDGE_MARGIN;
    el.style.left = left + "px";
    el.style.top = top + "px";
  }

  // Trigger the open animation on the next frame so the transition runs
  // from the pre-mount transform/opacity state.
  requestAnimationFrame(() => el.classList.add("open"));

  // Keyboard. ArrowLeft on a flyout collapses just it; on the root it
  // does nothing (the parent's handler resumes through the stack).
  ctrl.unregisterKb = wireContextMenuKeyboard(el, kbItems, () => closeFrom(depth), {
    onLeft: depth > 0 ? () => closeFrom(depth) : null,
  });

  // One outside-click listener per stack — registered on the root.
  if (depth === 0) {
    setTimeout(() => {
      const onOutside = (ev) => {
        for (const c of stack) if (c.el.contains(ev.target)) return;
        closeAllMenus();
      };
      ctrl.outsideListener = onOutside;
      document.addEventListener("pointerdown", onOutside, true);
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
