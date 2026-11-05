// Shared HTML5 drag-to-reorder for toolkit strips (terminal tabs today;
// any each()-driven row/tab strip tomorrow). Dropping on the trailing half
// of an item inserts after it, so the far end of the strip is reachable.
// Lives in sdk/gui so DOM-free toolkit apps
// can call Widget.reorderable() without reaching into shell chrome.
//
// Contract:
//   - Widget.reorderable owns the DOM wiring and applies drag/drop appearance
//     through the widget style system. The grabbing cursor and ghost opacity
//     wait until the press is held or the pointer moves — a click keeps the
//     item's own cursor.
//   - Each item carries its stable data-id + draggable="true"
//     (Widget.reorderItem(id)).
//   - Nested click targets that must NOT start a drag (a tab's close
//     button) opt out with data-no-drag (Widget.noDrag()).
//   - onItemReorder receives { item, target, after }; the caller mutates its
//     signal array (applyReorder is the pure helper). each() re-asserts
//     DOM order from the new array — identities stay retained.
//   - Strips that pass the SAME `mime` can hand items to each other: a drop
//     whose drag started in another strip reports onItemAdopt({ item,
//     target, after }) instead (target null = dropped on empty space →
//     append). A strip with no onItemAdopt handler refuses foreign drags. Terminal's per-window tab strips use this to move a live tab
//     between two Terminal windows.
//
// The DOM wiring lives privately beside Widget.reorderable in toolkit.ts.
// This module contains only the public value contract, stable selector names,
// and pure list transformation.

/** How a reorderable strip runs: the axis its halves split on, and the drag kind it shares. */
export interface ReorderableOptions {
  /** Which half of an item a drop lands in: "x" (left/right, a tab bar; the default) or "y" (a list). */
  axis?: "x" | "y";
  /**
   * The kind of drag the strip takes (made up per strip when absent). Strips
   * given the SAME kind can hand items to each other through `onItemAdopt`.
   */
  mime?: string;
}

/** An item dropped at another place in its own strip: move `item` before `target` (after it when `after`). */
export interface ItemReorder {
  /** The id of the item that moved. */
  readonly item: string;
  /** The id of the item it was dropped on. */
  readonly target: string;
  /** Whether it goes after the target (it landed on the target's trailing half). */
  readonly after: boolean;
}

/** An item from ANOTHER strip of the same kind dropped here: before `target` (after it when `after`; null: at the end). */
export interface ItemAdopt {
  /** The id of the item, in the strip it came from. */
  readonly item: string;
  /** The id of the item it was dropped on, or null when it landed past the last one. */
  readonly target: string | null;
  /** Whether it goes after the target. */
  readonly after: boolean;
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
  if (item === undefined) return items.slice();
  let insertAt = next.findIndex((i) => getId(i) === targetId);
  if (insertAt < 0) return items.slice();
  if (after) insertAt += 1;
  next.splice(insertAt, 0, item);
  return next;
}
