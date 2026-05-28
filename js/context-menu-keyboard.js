// Keyboard wiring shared by desktop-menu.js and amp/menu.js. Tracks the
// currently-highlighted item, syncs hover to keyboard nav, and consumes
// Escape / Arrow / Enter / Tab / first-letter via the global broker so the
// active game doesn't also see them.

import { pushHandler } from "./keyboard.js";

const HIGHLIGHT_CLASS = "is-highlighted";

// Wire a freshly-mounted context menu for keyboard navigation. `items` is an
// array of { el, label, activate, expand? } — the elements live inside
// `menuEl`. `activate()` runs on Enter / Space / click. `expand()`, when
// provided, runs on ArrowRight (used for folders that open a submenu without
// closing the parent). `onClose` is invoked after Escape or activation so the
// caller can tear the menu down. `opts.onLeft`, when provided, runs on
// ArrowLeft (used by submenus to collapse back to the parent).
//
// Returns an unregister function — call it from the menu's close path so the
// broker handler doesn't outlive the menu DOM.
export function wireContextMenuKeyboard(menuEl, items, onClose, opts = {}) {
  if (items.length === 0) return () => {};

  // Start highlight on the first .is-current item if any, else the first.
  let active = items.findIndex((it) => it.el.classList.contains("is-current"));
  if (active < 0) active = 0;
  applyHighlight(items, active);

  // Mouse hover updates the active index so the keyboard and pointer never
  // disagree about which item is "selected".
  items.forEach((it, i) => {
    it.el.addEventListener("mousemove", () => {
      if (active !== i) {
        active = i;
        applyHighlight(items, active);
      }
    });
  });

  // Type-to-jump: typing a printable character jumps to the next item whose
  // label starts with that letter (case-insensitive), wrapping around. Matches
  // the Filer / Winamp behaviour the user is likely expecting.
  function jumpToLetter(ch) {
    const lo = ch.toLowerCase();
    const n = items.length;
    for (let off = 1; off <= n; off++) {
      const i = (active + off) % n;
      if (items[i].label && items[i].label.toLowerCase().startsWith(lo)) {
        active = i;
        applyHighlight(items, active);
        return true;
      }
    }
    return false;
  }

  const unregister = pushHandler("context-menu", (e) => {
    if (e.key === "Escape") {
      onClose();
      return true;
    }
    if (e.key === "ArrowDown") {
      active = (active + 1) % items.length;
      applyHighlight(items, active);
      return true;
    }
    if (e.key === "ArrowUp") {
      active = (active - 1 + items.length) % items.length;
      applyHighlight(items, active);
      return true;
    }
    if (e.key === "Home") {
      active = 0;
      applyHighlight(items, active);
      return true;
    }
    if (e.key === "End") {
      active = items.length - 1;
      applyHighlight(items, active);
      return true;
    }
    if (e.key === "ArrowRight") {
      const it = items[active];
      if (it && it.expand) {
        it.expand();
        return true;
      }
      return false;
    }
    if (e.key === "ArrowLeft") {
      if (opts.onLeft) {
        opts.onLeft();
        return true;
      }
      return false;
    }
    if (e.key === "Enter" || e.key === " ") {
      // activate may return false to opt out of the auto-close (e.g.
      // submenu-parent rows that want the parent to stay visible while
      // the flyout shows).
      const ret = items[active].activate();
      if (ret !== false) onClose();
      return true;
    }
    if (e.key === "Tab") {
      onClose();
      return true;
    }
    // Single printable character → type-to-jump. Skip modifiers so we don't
    // hijack Cmd+key shortcuts.
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      return jumpToLetter(e.key);
    }
    return false;
  });
  return unregister;
}

function applyHighlight(items, idx) {
  for (let i = 0; i < items.length; i++) {
    items[i].el.classList.toggle(HIGHLIGHT_CLASS, i === idx);
  }
  // Scroll the highlighted row into view for long menus.
  const el = items[idx]?.el;
  if (el && typeof el.scrollIntoView === "function") {
    el.scrollIntoView({ block: "nearest" });
  }
}
