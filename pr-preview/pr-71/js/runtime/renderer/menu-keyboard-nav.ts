// Shared menu keyboard-nav helper — wires ArrowUp/Down/Home/End/Enter/Space/
// Escape/Tab/ArrowRight/ArrowLeft/typeahead onto a list of activatable menu rows.
// Used by every popup surface that needs keyboard nav: context/app menus, the
// Start menu. Registered through pc-os/keyboard.pushHandler (top-of-stack, as
// the most-recently-opened popup), and deregistered on close — so the broker
// delivers keys to the topmost menu and falls through to global handlers when
// nothing is consumed.
//
// Faithful v1 parity (v1 js/context-menu-keyboard.js + wireContextMenuKeyboard).
// The helper receives NO raw KeyboardEvent — it works entirely with inert
// KeyEvent plain-data objects (projected by the broker) and HTMLElement refs
// that stay host-realm. This keeps the interface safe for host-realm callers
// while preserving the SES contract.
//
// TYPEAHEAD: characters accumulate into a buffer (reset 800ms after the last
// keystroke, via host globalThis.setTimeout) and the nav jumps to the next
// item whose label starts with the buffer string (case-insensitive), wrapping
// from the current position. Single characters are the common case; multi-char
// lets a user type "set" to jump past "Save" to "Settings".
//
// SUBMENU ArrowRight/Left: if the current NavItem carries an `expand` function,
// ArrowRight calls it; ArrowLeft calls `opts.onLeft` when provided (a flyout
// collapses one level). If neither condition applies the key is NOT consumed so
// it falls through the broker stack to any parent-level handler.
//
// MOUSE SYNC: callers pass the realized nav-item elements so the helper can
// attach `mousemove` listeners that sync the keyboard highlight to pointer
// position — keyboard and mouse never disagree about the active row.

import { pushHandler } from "/js/runtime/capabilities/keyboard.ts";
import type { KeyEvent } from "/js/runtime/capabilities/keyboard.ts";

// One activatable row handed to the helper. The helper holds DOM refs because
// it runs entirely in the host realm (never crosses into a SES compartment).
export interface NavItem {
  /** The realized HTMLElement for this row (used to apply the highlight and
   *  wire mouse-move sync). */
  el: HTMLElement;
  /** The display text of the row, used for typeahead matching. */
  label: string;
  /** Called when Enter / Space activates this row. Return false to suppress
   *  the auto-close (used for submenu-parent rows that keep the parent visible
   *  while the flyout opens). */
  activate: () => boolean | void;
  /** Called by ArrowRight when this row can open a submenu. Omit for leaves. */
  expand?: () => void;
}

export interface MenuKeyboardNavOpts {
  /** Called when the menu should close (Escape, Tab, non-false activation).
   *  The helper itself does NOT close the popup — that is the caller's job. */
  onClose: () => void;
  /** Called on ArrowLeft when this popup is a flyout (depth > 0). Omit for a
   *  root menu — ArrowLeft on the root is not consumed (falls through). */
  onLeft?: (() => void) | null;
  /** Broker handler name (for debug `__kbStack()`). Defaults to "menu-kb". */
  handlerName?: string;
  /** Called when the highlight moves to (`highlighted=true`) or away from
   *  (`highlighted=false`) a nav item's element. Default implementation writes
   *  `data-state="highlighted"` / restores the original state, which covers
   *  items that use CSS `[data-state]` selectors (the `menu.tsx` widget path).
   *  Override for emotion-inline-styled items (menu-host) where the visual
   *  state must be applied as direct inline CSS. */
  onHighlightChange?: (el: HTMLElement, highlighted: boolean, origState: string) => void;
}

// The data-state values our highlight management writes onto item elements.
// Items that are not highlighted keep whatever state the renderer stamped
// (default | current | open | disabled). We only flip "highlighted" on/off.
const STATE_HIGHLIGHTED = "highlighted";

// Typeahead buffer lifetime after the last keystroke.
const TYPEAHEAD_RESET_MS = 800;

/** Wire keyboard navigation onto an already-opened popup's activatable rows.
 *
 *  Returns an `unregister` function — call it from the popup's close path so
 *  the broker handler does not outlive the menu DOM. */
export function wireMenuKeyboardNav(items: NavItem[], opts: MenuKeyboardNavOpts): () => void {
  if (items.length === 0) return (): void => {};

  const applyFn = opts.onHighlightChange ?? defaultHighlightChange;

  // Initial highlight: first `data-current` item if any, else the first item.
  let active = items.findIndex((it) => it.el.dataset["state"] === "current" || it.el.dataset["current"] !== undefined);
  if (active < 0) active = 0;
  applyHighlight(items, active, applyFn);

  // Mouse hover sync — updating `active` so keyboard and pointer agree.
  for (let i = 0; i < items.length; i++) {
    const idx = i; // stable closure capture
    items[i].el.addEventListener("mousemove", () => {
      if (active !== idx) {
        active = idx;
        applyHighlight(items, active, applyFn);
      }
    });
  }

  // Typeahead state — host-realm setTimeout (globalThis.*) to avoid bare
  // `setTimeout` identifier which the DOM-ban lint would flag in a pc-os file.
  // menu-keyboard-nav.ts is a pc-ui-dom file (host realm), so bare setTimeout
  // is allowed; we use it directly here.
  let typeBuffer = "";
  let typeTimer = 0;

  /** Jump to the next item (from current + 1, wrapping) whose label starts
   *  with `buf` (case-insensitive). Returns true if a match was found. */
  function jumpToBuffer(buf: string): boolean {
    const lo = buf.toLowerCase();
    const n = items.length;
    for (let off = 1; off <= n; off++) {
      const i = (active + off) % n;
      if (items[i].label.toLowerCase().startsWith(lo)) {
        active = i;
        applyHighlight(items, active, applyFn);
        return true;
      }
    }
    return false;
  }

  const unregister = pushHandler(opts.handlerName ?? "menu-kb", (e: KeyEvent): boolean => {
    if (e.key === "Escape") {
      opts.onClose();
      return true;
    }
    if (e.key === "Tab") {
      opts.onClose();
      return true;
    }
    if (e.key === "ArrowDown") {
      active = (active + 1) % items.length;
      applyHighlight(items, active, applyFn);
      return true;
    }
    if (e.key === "ArrowUp") {
      active = (active - 1 + items.length) % items.length;
      applyHighlight(items, active, applyFn);
      return true;
    }
    if (e.key === "Home") {
      active = 0;
      applyHighlight(items, active, applyFn);
      return true;
    }
    if (e.key === "End") {
      active = items.length - 1;
      applyHighlight(items, active, applyFn);
      return true;
    }
    if (e.key === "ArrowRight") {
      const it = items[active];
      if (it?.expand) {
        it.expand();
        return true;
      }
      // Not consumed — falls through the broker stack.
      return false;
    }
    if (e.key === "ArrowLeft") {
      if (opts.onLeft) {
        opts.onLeft();
        return true;
      }
      // Root menu: not consumed.
      return false;
    }
    if (e.key === "Enter" || e.key === " ") {
      const it = items[active];
      if (it) {
        const ret = it.activate();
        // activate() returns false to suppress auto-close (submenu parent keeps
        // the parent menu open while the flyout appears).
        if (ret !== false) opts.onClose();
      }
      return true;
    }
    // Single printable character (no modifier chord) → typeahead.
    if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (typeTimer) clearTimeout(typeTimer);
      typeBuffer += e.key;
      typeTimer = setTimeout(() => {
        typeBuffer = "";
        typeTimer = 0;
      }, TYPEAHEAD_RESET_MS);
      return jumpToBuffer(typeBuffer);
    }
    return false;
  });

  return (): void => {
    if (typeTimer) {
      clearTimeout(typeTimer);
      typeTimer = 0;
    }
    unregister();
    // Strip residual highlight so re-used DOM elements don't show a stale state.
    clearHighlight(items, active, applyFn);
  };
}

type HighlightChangeFn = (el: HTMLElement, highlighted: boolean, origState: string) => void;

/** Default highlight implementation: writes `data-state="highlighted"` on the
 *  highlighted element and restores the original `data-state` on others. Correct
 *  for items that use CSS `[data-state]` selectors (the `menu.tsx` widget path
 *  via `menuItemRecipe`). */
function defaultHighlightChange(el: HTMLElement, highlighted: boolean, origState: string): void {
  if (highlighted) {
    el.dataset["state"] = STATE_HIGHLIGHTED;
  } else {
    if (el.dataset["state"] === STATE_HIGHLIGHTED) {
      el.dataset["state"] = origState;
    }
  }
}

/** Apply the keyboard highlight to `items[idx]` and clear it from all others.
 *  Calls `applyFn` for every item so the caller's visual state is always
 *  correct — this handles both data-state-based and inline-CSS-based callers.
 *  Also scrolls the highlighted element into view. */
function applyHighlight(items: NavItem[], idx: number, applyFn: HighlightChangeFn): void {
  for (let i = 0; i < items.length; i++) {
    const el = items[i].el;
    const origState = el.dataset["navOrigState"] ?? "default";
    applyFn(el, i === idx, origState);
  }
  // Scroll the highlighted element into view (tall menus stay usable).
  items[idx]?.el.scrollIntoView({ block: "nearest" });
}

/** Clear the highlight from all items when the nav helper is being torn down.
 *  Restores the original state on all elements without scrolling. */
function clearHighlight(items: NavItem[], _idx: number, applyFn: HighlightChangeFn): void {
  for (const it of items) {
    const origState = it.el.dataset["navOrigState"] ?? "default";
    applyFn(it.el, false, origState);
  }
}

/** Snapshot the pre-nav `data-state` on each item element so `applyHighlight`
 *  can restore it when the highlight moves away. Call this ONCE after the menu
 *  is rendered and before `wireMenuKeyboardNav`. The snapshot is written into
 *  `data-nav-orig-state` on each element so it persists across highlight moves
 *  without a separate side-table. */
export function snapshotNavStates(items: NavItem[]): void {
  for (const it of items) {
    // dataset reads hyphenated keys as camelCase — "navOrigState" ↔ data-nav-orig-state.
    it.el.dataset["navOrigState"] = it.el.dataset["state"] ?? "default";
  }
}
