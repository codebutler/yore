// MenuNav — the AGNOSTIC menu keyboard-navigation policy (no DOM). Owns the
// active-row cursor, the typeahead buffer, and the Arrow/Home/End/Enter/Space/
// Escape/Tab/typeahead dispatch over an abstract row list. The DOM binding
// (js/platform/dom/dialog/menu-keyboard-nav.ts) builds the rows from realized
// elements and supplies a `highlight(i)` callback that scrolls + restyles the
// element; this module never touches a node. Faithful to v1
// js/context-menu-keyboard.js. A non-DOM backend reuses this exact policy.
import type { KeyEvent } from "/js/platform/contract/input.ts";

/** One activatable row in the abstract nav model (no element ref). */
export interface NavRow {
  /** Display text — used for typeahead matching. */
  label: string;
  /** Enter/Space activation. Return false to SUPPRESS auto-close (a submenu
   *  parent keeps the parent menu open while its flyout appears). */
  activate: () => boolean | void;
  /** ArrowRight opens a submenu when present; leaves omit it. */
  expand?: () => void;
}

export interface MenuNavOpts {
  /** Apply the visual highlight + scroll-into-view for the active row. Called on
   *  the initial highlight and on every cursor move. */
  highlight: (active: number) => void;
  /** Escape / Tab / a non-suppressed activation — the binding closes the popup. */
  onClose: () => void;
  /** ArrowLeft in a flyout (collapse one level); null on a root menu so the key
   *  falls through the broker stack uncconsumed. */
  onLeft?: (() => void) | null;
  /** Initial active row (the binding derives it from data-current); default 0. */
  initialActive?: number;
  /** Typeahead buffer reset delay after the last keystroke; default 800ms. */
  typeaheadResetMs?: number;
}

export interface MenuNav {
  /** Dispatch one key; returns true when consumed. */
  handleKey: (e: KeyEvent) => boolean;
  /** Pointer-hover sync — set the active row (re-highlights when it changes). */
  setActive: (i: number) => void;
  /** Current active index. */
  active: () => number;
  /** Cancel the typeahead timer (the binding calls this on teardown). */
  dispose: () => void;
}

const TYPEAHEAD_RESET_MS = 800;

/**
 * Create the keyboard-nav state machine over `items`. Pure policy: it tracks the
 * active cursor + the typeahead buffer and maps keys to cursor moves / activation
 * / expand / close, driving the supplied `highlight` + `onClose` + `onLeft`
 * callbacks. The initial highlight fires synchronously on creation.
 */
export function createMenuNav(items: NavRow[], opts: MenuNavOpts): MenuNav {
  let active = opts.initialActive != null && opts.initialActive >= 0 ? opts.initialActive : 0;
  const resetMs = opts.typeaheadResetMs ?? TYPEAHEAD_RESET_MS;
  let typeBuffer = "";
  let typeTimer = 0;

  const move = (i: number): void => {
    active = i;
    opts.highlight(active);
  };
  const setActive = (i: number): void => {
    if (i === active || i < 0 || i >= items.length) return;
    move(i);
  };

  // Jump to the next item (from active+1, wrapping) whose label starts with
  // `buf` (case-insensitive). Returns true on a match.
  const jumpToBuffer = (buf: string): boolean => {
    const lo = buf.toLowerCase();
    const n = items.length;
    for (let off = 1; off <= n; off++) {
      const i = (active + off) % n;
      if (items[i].label.toLowerCase().startsWith(lo)) {
        move(i);
        return true;
      }
    }
    return false;
  };

  const handleKey = (e: KeyEvent): boolean => {
    if (items.length === 0) return false;
    if (e.key === "Escape" || e.key === "Tab") {
      opts.onClose();
      return true;
    }
    if (e.key === "ArrowDown") {
      move((active + 1) % items.length);
      return true;
    }
    if (e.key === "ArrowUp") {
      move((active - 1 + items.length) % items.length);
      return true;
    }
    if (e.key === "Home") {
      move(0);
      return true;
    }
    if (e.key === "End") {
      move(items.length - 1);
      return true;
    }
    if (e.key === "ArrowRight") {
      const it = items[active];
      if (it?.expand) {
        it.expand();
        return true;
      }
      return false; // not consumed — falls through the broker stack
    }
    if (e.key === "ArrowLeft") {
      if (opts.onLeft) {
        opts.onLeft();
        return true;
      }
      return false; // root menu: not consumed
    }
    if (e.key === "Enter" || e.key === " ") {
      const it = items[active];
      if (it) {
        const ret = it.activate();
        // activate() returns false to suppress auto-close (submenu parent).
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
      }, resetMs);
      return jumpToBuffer(typeBuffer);
    }
    return false;
  };

  // Initial highlight (matches v1's apply-on-wire).
  opts.highlight(active);

  const dispose = (): void => {
    if (typeTimer) {
      clearTimeout(typeTimer);
      typeTimer = 0;
    }
  };

  return { handleKey, setActive, active: () => active, dispose };
}
