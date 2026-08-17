// Shared HTML5 drag-to-reorder for toolkit strips (terminal tabs today;
// any each()-driven row/tab strip tomorrow). Same half-of-target hit-test
// the taskbar's js/taskbar/drag-reorder.ts uses: dropping on the trailing
// half of an item inserts after it, so the far end of the strip is
// reachable. Lives in sdk/gui (not js/taskbar) so DOM-free toolkit apps
// can call Widget.reorderable() without reaching into shell chrome.
//
// Contract:
//   - Widget.reorderable owns the DOM wiring and adopts the indicator
//     micro-sheet (REORDER_CSS).
//   - Each item carries REORDER_ITEM_CLASS + data-id + draggable="true"
//     (Widget.reorderItem(id)).
//   - Nested click targets that must NOT start a drag (a tab's close
//     button) opt out with data-no-drag (Widget.noDrag()).
//   - onReorder receives (srcId, targetId, after); the caller mutates its
//     signal array (applyReorder is the pure helper). each() re-asserts
//     DOM order from the new array — identities stay retained.
//   - Strips that pass the SAME `mime` can hand items to each other: a drop
//     whose drag started in another strip calls onAdopt(srcId, targetId|null,
//     after) instead of onReorder (targetId null = dropped on empty space →
//     append). Terminal's per-window tab strips use this to move a live tab
//     between two Terminal windows.
//
// The DOM wiring lives privately beside Widget.reorderable in toolkit.ts.
// This module contains only the public value contract, indicator CSS, and
// pure list transformation.

export const REORDER_STRIP_CLASS = "yore-reorder-strip";
export const REORDER_ITEM_CLASS = "yore-reorder-item";

/** Micro-sheet for the strip host's rootCss — dims the source while in
 *  flight and paints an accent edge on the half of the target the drop
 *  will land. Axis flips via data-reorder-axis on the strip. */
export const REORDER_CSS = `
.${REORDER_ITEM_CLASS}.dragging { opacity: 0.4; }
.${REORDER_STRIP_CLASS} .${REORDER_ITEM_CLASS}.drop-before {
  box-shadow: inset 2px 0 0 0 rgb(var(--c-accent) / 0.95);
}
.${REORDER_STRIP_CLASS} .${REORDER_ITEM_CLASS}.drop-after {
  box-shadow: inset -2px 0 0 0 rgb(var(--c-accent) / 0.95);
}
.${REORDER_STRIP_CLASS}[data-reorder-axis="y"] .${REORDER_ITEM_CLASS}.drop-before {
  box-shadow: inset 0 2px 0 0 rgb(var(--c-accent) / 0.95);
}
.${REORDER_STRIP_CLASS}[data-reorder-axis="y"] .${REORDER_ITEM_CLASS}.drop-after {
  box-shadow: inset 0 -2px 0 0 rgb(var(--c-accent) / 0.95);
}
`;

export interface ReorderableOpts {
  /** Called when the user drops — mutate the backing list (see applyReorder). */
  onReorder(srcId: string, targetId: string, after: boolean): void;
  /**
   * Called when an item dragged from a DIFFERENT strip (one sharing this
   * strip's `mime`) is dropped here — the cross-window/cross-strip move.
   * `targetId` is the item the drop landed on, or null when it landed on the
   * strip's empty space (append at the end). Omit to reject foreign drags,
   * which is the default (and what a per-strip auto-minted mime enforces
   * anyway). Terminal's tab strips share one mime so a tab can be dragged
   * from one Terminal window into another.
   */
  onAdopt?(srcId: string, targetId: string | null, after: boolean): void;
  /** Half-of-target axis. Default "x" (horizontal strips / tab bars). */
  axis?: "x" | "y";
  /** Private drag MIME so strips don't collide with each other or VFS drops.
   *  Auto-minted per wire call if omitted; pass a SHARED value to let sibling
   *  strips adopt each other's items (with `onAdopt`). */
  mime?: string;
}

/** Pure list reorder — move the item with `srcId` before/after `targetId`.
 *  Stable-identity safe: returns a new array of the SAME item references.
 *  No-ops (returns a shallow copy of the input) when either id is missing
 *  or src === target. */
export function applyReorder<T>(
  items: readonly T[],
  getId: (item: T) => string,
  srcId: string,
  targetId: string,
  after: boolean,
): T[] {
  if (srcId === targetId) return items.slice();
  const from = items.findIndex((i) => getId(i) === srcId);
  if (from < 0) return items.slice();
  const next = items.slice();
  const [item] = next.splice(from, 1);
  let insertAt = next.findIndex((i) => getId(i) === targetId);
  if (insertAt < 0) return items.slice();
  if (after) insertAt += 1;
  next.splice(insertAt, 0, item);
  return next;
}
