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
//       swatch?,        // a CSS color rendered as a flat chip in the icon
//                       // slot (Stickies' paper picker) — instead of icon
//       current?, disabled?, separator?, header?,
//       indicator?: 'radio' | 'check',
//       trailingIcon?,  // px- class rendered right-aligned (before the
//                       // indicator), e.g. px-download for "needs install"
//       keepOpen?,      // action runs but the menu STAYS open (settings rows)
//       radioGroup?,    // with keepOpen: activating updates is-current across
//                       // the group's rows in place, so the toggle is visible
//     }]
//     `items` may be an array OR an async function returning an array
//     (lazy submenus). A row with `items` becomes a submenu parent.
//   closeAllMenus()
//
// For custom-chrome menus (e.g. the start menu's sidebar + slide
// animation) use menu-triangle.js + context-menu-keyboard.js directly —
// don't try to shoehorn those into openMenu.

import { wireContextMenuKeyboard } from "./context-menu-keyboard.js";
import { beginSafeZone, endSafeZone, safeOpen, cancelPending } from "./menu-triangle.js";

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
  if (it.radioGroup) el.dataset.radioGroup = it.radioGroup;
  const hasSub = !!it.items;
  if (hasSub) el.classList.add("has-submenu");

  if (it.icon) {
    const ico = document.createElement("span");
    ico.className = "cb-context-menu-icon px-icon " + it.icon;
    el.appendChild(ico);
  } else if (it.swatch) {
    // Flat color chip in the icon slot (no px-icon mask) — the caller
    // passes a resolved CSS color, e.g. Stickies' paper palette.
    const ico = document.createElement("span");
    ico.className = "cb-context-menu-icon";
    ico.style.background = it.swatch;
    ico.style.border = "1px solid rgb(0 0 0 / 0.25)";
    el.appendChild(ico);
  }
  const labelEl = document.createElement("span");
  labelEl.className = "cb-context-menu-label";
  labelEl.textContent = it.label;
  // Optional inline CSS for the label, e.g. cb-select's font-family
  // picker uses this so each option previews in its own typeface.
  if (it.labelStyle) labelEl.setAttribute("style", it.labelStyle);
  el.appendChild(labelEl);
  if (it.trailingIcon) {
    el.classList.add("has-trailing");
    const t = document.createElement("span");
    t.className = "cb-context-menu-trailing px-icon " + it.trailingIcon;
    el.appendChild(t);
  }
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
    const activate = () => {
      try {
        it.action?.();
      } catch (err) {
        console.error("[menu] action threw:", err);
      }
      if (!it.keepOpen) return;
      // keepOpen radio row: reflect the new pick in place.
      if (it.radioGroup && ctrl.el) {
        for (const row of ctrl.el.querySelectorAll(`[data-radio-group="${it.radioGroup}"]`)) {
          row.classList.toggle("is-current", row === el);
        }
      }
    };
    el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!it.keepOpen) closeAllMenus();
      activate();
    });
    if (it.keepOpen) it._activate = activate;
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
      : it.keepOpen
        ? () => {
            it._activate?.();
            return false; // keep the menu open (settings row)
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

  // Mount into the topmost open native <dialog> when one exists, otherwise
  // document.body. A modal <dialog> (boot/login panels, mountWindow modals)
  // lives in the browser's top layer — anything in plain document.body renders
  // BEHIND it no matter its z-index, so a menu opened from inside a modal
  // (e.g. cb-select in the Log Off panel) would be hidden. Parenting the menu
  // to that same dialog puts it in the dialog's stacking context, where the
  // menu's z-index lifts it above the dialog body. Flyouts inherit the same
  // parent as their root via the open menu still being in that dialog.
  const openDialogs = document.querySelectorAll("dialog[open]");
  const mountParent = openDialogs.length ? openDialogs[openDialogs.length - 1] : document.body;
  mountParent.appendChild(el);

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
