// Start-menu keyboard navigation — pc-os/keyboard pushHandler wiring.
//
// Drives arrow-key nav (Up/Down/Left/Right), Enter (activate), Esc (close
// deepest level first), and printable-char typeahead over the current row list.
// All logic is pure index math over string arrays — no HTMLElement reads.
// 0 DOM ops.
import { pushHandler } from "pc-os/keyboard";
import type { KeyEvent } from "pc-os/keyboard";

/** One navigable row. */
export interface NavRow {
  /** Display label (for typeahead matching). */
  label: string;
  /** Called when the row is activated (Enter or click). */
  activate: () => void;
  /** If present, opens the flyout for this row (ArrowRight). */
  expand?: () => void;
  /** True for rows that should be skipped by keyboard nav (separators, disabled). */
  skip?: boolean;
}

export interface StartMenuKeyboardOptions {
  /** Returns the current root rows (re-read each keypress). */
  getRows: () => NavRow[];
  /** Returns the current flyout rows, or null if no flyout is open. */
  getFlyoutRows: () => NavRow[] | null;
  /** Current highlight index in the root list, or -1. */
  getHighlight: () => number;
  /** Set highlight index in the root list. -1 = none. */
  setHighlight: (idx: number) => void;
  /** Current flyout highlight index, or -1. */
  getFlyoutHighlight: () => number;
  /** Set flyout highlight. */
  setFlyoutHighlight: (idx: number) => void;
  /** Close the flyout (ArrowLeft, or Esc when flyout is open). */
  closeFlyout: () => void;
  /** Close the whole menu (Esc when no flyout). */
  closeMenu: () => void;
}

/** Navigate to the next non-skipped row in direction +1 or -1. Returns new idx, or current if nothing found. */
function moveIdx(rows: NavRow[], current: number, delta: 1 | -1): number {
  if (rows.length === 0) return -1;
  let idx = current + delta;
  for (let i = 0; i < rows.length; i++) {
    const candidate = (idx + rows.length * rows.length) % rows.length;
    if (!rows[candidate]?.skip) return candidate;
    idx += delta;
  }
  return current;
}

/** Find first row whose label starts with the typed character (case-insensitive). */
function typeaheadIdx(rows: NavRow[], ch: string, startAfter: number): number {
  const c = ch.toLowerCase();
  const len = rows.length;
  for (let offset = 1; offset <= len; offset++) {
    const idx = (startAfter + offset) % len;
    const row = rows[idx];
    if (row && !row.skip && row.label.toLowerCase().startsWith(c)) return idx;
  }
  return -1;
}

/**
 * Install Start-menu keyboard navigation via pc-os/keyboard pushHandler.
 * Returns an unregister function — call it when the menu closes.
 */
export function installStartMenuKeyboard(opts: StartMenuKeyboardOptions): () => void {
  const unregister = pushHandler("start-menu", (e: KeyEvent): boolean => {
    const flyoutRows = opts.getFlyoutRows();
    const inFlyout = flyoutRows !== null;

    // Esc: close flyout first, then menu.
    if (e.key === "Escape") {
      if (inFlyout) { opts.closeFlyout(); return true; }
      opts.closeMenu();
      return true;
    }

    // Arrow Up/Down navigate the current list.
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const delta: 1 | -1 = e.key === "ArrowDown" ? 1 : -1;
      if (inFlyout && flyoutRows) {
        const next = moveIdx(flyoutRows, opts.getFlyoutHighlight(), delta);
        opts.setFlyoutHighlight(next);
      } else {
        const rows = opts.getRows();
        const next = moveIdx(rows, opts.getHighlight(), delta);
        opts.setHighlight(next);
      }
      return true;
    }

    // ArrowRight: expand flyout for highlighted root row.
    if (e.key === "ArrowRight" && !inFlyout) {
      const rows = opts.getRows();
      const hi = opts.getHighlight();
      const row = hi >= 0 ? rows[hi] : undefined;
      if (row?.expand) { row.expand(); return true; }
      return false;
    }

    // ArrowLeft: close flyout (or no-op if none).
    if (e.key === "ArrowLeft" && inFlyout) {
      opts.closeFlyout();
      return true;
    }

    // Enter: activate highlighted row.
    if (e.key === "Enter") {
      if (inFlyout && flyoutRows) {
        const hi = opts.getFlyoutHighlight();
        const row = hi >= 0 ? flyoutRows[hi] : undefined;
        if (row) { row.activate(); return true; }
      } else {
        const rows = opts.getRows();
        const hi = opts.getHighlight();
        const row = hi >= 0 ? rows[hi] : undefined;
        if (row) { row.activate(); return true; }
      }
      return false;
    }

    // Printable character: typeahead jump.
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (inFlyout && flyoutRows) {
        const hi = opts.getFlyoutHighlight();
        const next = typeaheadIdx(flyoutRows, e.key, hi);
        if (next >= 0) { opts.setFlyoutHighlight(next); return true; }
      } else {
        const rows = opts.getRows();
        const hi = opts.getHighlight();
        const next = typeaheadIdx(rows, e.key, hi);
        if (next >= 0) { opts.setHighlight(next); return true; }
      }
      return false;
    }

    return false;
  });

  return unregister;
}
