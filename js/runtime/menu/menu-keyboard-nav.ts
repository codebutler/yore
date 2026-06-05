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
// KeyEvent plain-data objects (projected by the broker) and inert BoxHandles
// (no raw DOM nodes). This keeps the interface safe + node-free.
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
// MOUSE SYNC: the surface wires each row's onPointerMove to the returned
// `setActive(i)` so the keyboard highlight follows the pointer — keyboard and
// mouse never disagree about the active row. The helper attaches no listeners
// itself; it works purely through inert box handles.

import { pushHandler } from "/js/runtime/capabilities/keyboard.ts";
import { createMenuNav, type NavRow } from "/js/runtime/chrome-host/menu-nav.ts";
import type { BoxHandle } from "/js/ui/types.ts";

// One activatable row handed to the helper — identified by its inert box handle.
export interface NavItem {
  /** The row's inert box handle — apply the highlight, scroll into view, and read
   *  its data-state for the initial highlight. Never a raw node. */
  box: BoxHandle;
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
  onHighlightChange?: (box: BoxHandle, highlighted: boolean, origState: string) => void;
}

/** The teardown + pointer-sync handle wireMenuKeyboardNav returns. */
export interface MenuKeyboardNavHandle {
  /** Dispose the nav, deregister the broker handler, clear the highlight. */
  unregister: () => void;
  /** Sync the active row to index `i`. The surface's row onPointerMove calls
   *  this so the keyboard highlight follows the pointer. */
  setActive: (i: number) => void;
}

// The data-state values our highlight management writes onto item elements.
// Items that are not highlighted keep whatever state the renderer stamped
// (default | current | open | disabled). We only flip "highlighted" on/off.
const STATE_HIGHLIGHTED = "highlighted";

/** Wire keyboard navigation onto an already-opened popup's activatable rows.
 *
 *  This is the thin DOM BINDING over the agnostic nav policy (createMenuNav,
 *  js/runtime/chrome-host/menu-nav.ts): it derives the abstract NavRow[] +
 *  initial-active index from the realized elements, applies the highlight to
 *  the elements (scroll-into-view + the inline/data-state restyle), and routes
 *  the broker keydown into the policy. The cursor/typeahead/dispatch is owned by
 *  menu-nav; this file owns only the element glue.
 *
 *  Returns an `unregister` function — call it from the popup's close path so
 *  the broker handler does not outlive the menu DOM. */
export function wireMenuKeyboardNav(items: NavItem[], opts: MenuKeyboardNavOpts): MenuKeyboardNavHandle {
  if (items.length === 0) return { unregister: (): void => {}, setActive: (): void => {} };

  const applyFn = opts.onHighlightChange ?? defaultHighlightChange;

  // Initial active: first `data-current` item if any, else the first item.
  let initialActive = items.findIndex(
    (it) => it.box.getAttribute("data-state") === "current" || it.box.getAttribute("data-current") !== null,
  );
  if (initialActive < 0) initialActive = 0;

  // The abstract rows the policy operates on — handle-free (label + the row's
  // activate/expand closures, which already capture their own box).
  const rows: NavRow[] = items.map((it) => ({ label: it.label, activate: it.activate, expand: it.expand }));

  const nav = createMenuNav(rows, {
    // The policy calls this on the initial highlight + every cursor move; map it
    // back onto the boxes (this also scrolls the active row into view).
    highlight: (i: number) => applyHighlight(items, i, applyFn),
    onClose: opts.onClose,
    onLeft: opts.onLeft,
    initialActive,
  });

  const unregister = pushHandler(opts.handlerName ?? "menu-kb", nav.handleKey);

  return {
    unregister: (): void => {
      nav.dispose();
      unregister();
      // Strip residual highlight so re-used boxes don't show a stale state.
      clearHighlight(items, nav.active(), applyFn);
    },
    setActive: nav.setActive,
  };
}

type HighlightChangeFn = (box: BoxHandle, highlighted: boolean, origState: string) => void;

/** Default highlight implementation: writes `data-state="highlighted"` on the
 *  highlighted element and restores the original `data-state` on others. Correct
 *  for items that use CSS `[data-state]` selectors (the `menu.tsx` widget path
 *  via `menuItemRecipe`). */
function defaultHighlightChange(box: BoxHandle, highlighted: boolean, origState: string): void {
  if (highlighted) {
    box.setAttribute("data-state", STATE_HIGHLIGHTED);
  } else if (box.getAttribute("data-state") === STATE_HIGHLIGHTED) {
    box.setAttribute("data-state", origState);
  }
}

/** Apply the keyboard highlight to `items[idx]` and clear it from all others.
 *  Calls `applyFn` for every item so the caller's visual state is always
 *  correct — this handles both data-state-based and inline-CSS-based callers.
 *  Also scrolls the highlighted element into view. */
function applyHighlight(items: NavItem[], idx: number, applyFn: HighlightChangeFn): void {
  for (let i = 0; i < items.length; i++) {
    const box = items[i].box;
    const origState = box.getAttribute("data-nav-orig-state") ?? "default";
    applyFn(box, i === idx, origState);
  }
  // Scroll the highlighted row into view (tall menus stay usable).
  items[idx]?.box.scrollIntoView({ block: "nearest" });
}

/** Clear the highlight from all items when the nav helper is being torn down.
 *  Restores the original state on all elements without scrolling. */
function clearHighlight(items: NavItem[], _idx: number, applyFn: HighlightChangeFn): void {
  for (const it of items) {
    const origState = it.box.getAttribute("data-nav-orig-state") ?? "default";
    applyFn(it.box, false, origState);
  }
}

/** Snapshot the pre-nav `data-state` on each item element so `applyHighlight`
 *  can restore it when the highlight moves away. Call this ONCE after the menu
 *  is rendered and before `wireMenuKeyboardNav`. The snapshot is written into
 *  `data-nav-orig-state` on each element so it persists across highlight moves
 *  without a separate side-table. */
export function snapshotNavStates(items: NavItem[]): void {
  for (const it of items) {
    it.box.setAttribute("data-nav-orig-state", it.box.getAttribute("data-state") ?? "default");
  }
}
