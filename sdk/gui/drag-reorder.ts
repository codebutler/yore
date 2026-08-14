// Shared HTML5 drag-to-reorder for toolkit strips (terminal tabs today;
// any each()-driven row/tab strip tomorrow). Same half-of-target hit-test
// the taskbar's js/taskbar/drag-reorder.ts uses: dropping on the trailing
// half of an item inserts after it, so the far end of the strip is
// reachable. Lives in sdk/gui (not js/taskbar) so DOM-free toolkit apps
// can call Widget.reorderable() without reaching into shell chrome.
//
// Contract:
//   - Host calls wireReorderable (via Widget.reorderable) and adopts the
//     indicator micro-sheet (REORDER_CSS).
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
// All DOM reach goes through the platform `El` handle (query/queryAll/
// measure/class toggles) — no `.raw` / document / Element globals, so the
// gui-DOM gate stays green without an allowlist entry.

import type { El } from "../platform/dom.ts";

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

const ITEM_SEL = `.${REORDER_ITEM_CLASS}`;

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

let mimeSeq = 0;

/** Escape a value for use inside a double-quoted CSS attribute selector.
 *  Covers the characters CSS.escape would, without naming the CSS global
 *  (gui-DOM gate). */
function cssAttrEscape(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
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

function clearDropIndicators(host: El): void {
  for (const el of host.queryAll(`${ITEM_SEL}.drop-before, ${ITEM_SEL}.drop-after`)) {
    el.removeClass("drop-before");
    el.removeClass("drop-after");
  }
}

function itemEl(host: El, id: string): El | null {
  // data-id is set by Widget.id().
  return host.query(`${ITEM_SEL}[data-id="${cssAttrEscape(id)}"]`);
}

/**
 * Wire a strip host for drag-to-reorder. Events are delegated on the host
 * (same shape as Tree's row DnD) so each()-driven items don't each need
 * their own listeners. Returns a disposer.
 */
export function wireReorderable(host: El, opts: ReorderableOpts): () => void {
  const axis = opts.axis ?? "x";
  const mime = opts.mime ?? `application/x-yore-reorder-${++mimeSeq}`;
  // Non-null only while a drag that STARTED in this strip is in flight, so it
  // doubles as the local/foreign test (a drag from a sibling strip sharing the
  // mime never set it here). `getData` is unreadable before drop, so this is
  // the only signal available during dragover.
  let dragId: string | null = null;
  // Where the last dragover said the drop would land — carried to drop so an
  // empty-space (targetless) adopt still knows it means "append at the end".
  let pending: { id: string | null; after: boolean } | null = null;

  /**
   * The in-flight drag's id if it started HERE and its item is still in this
   * strip — otherwise null, meaning "foreign". The liveness re-check matters:
   * when a strip donates an item to a sibling, the dragged element leaves the
   * DOM with the drop, so its `dragend` never reaches this delegated listener
   * and `dragId` would stay set forever — after which the donor strip would
   * misread every later foreign drag as one of its own.
   */
  function localDragId(): string | null {
    if (dragId && itemEl(host, dragId)) return dragId;
    dragId = null;
    return null;
  }

  /** The strip's last item id — the anchor for a drop on empty space. */
  function lastItemId(): string | null {
    const items = host.queryAll(ITEM_SEL);
    return items.length ? (items[items.length - 1].getData("id") ?? null) : null;
  }

  function markDrop(id: string | null, after: boolean): void {
    clearDropIndicators(host);
    pending = { id, after };
    const el = id ? itemEl(host, id) : null;
    if (!el) return;
    el.toggleClass("drop-after", after);
    el.toggleClass("drop-before", !after);
  }

  const disposers = [
    host.onDragDelegated("dragstart", (t, e) => {
      // Nested affordances (close buttons) opt out — cancel the drag so a
      // press on the close glyph never lifts the tab.
      if (t.closest("[data-no-drag]")) {
        e.preventDefault();
        return;
      }
      const id = t.dataOf(ITEM_SEL, "id");
      if (id == null) return;
      dragId = id;
      e.data.setEffectAllowed("move");
      e.data.setData(mime, id);
      itemEl(host, id)?.addClass("dragging");
    }),
    host.onDragDelegated("dragend", () => {
      if (dragId) itemEl(host, dragId)?.removeClass("dragging");
      dragId = null;
      pending = null;
      clearDropIndicators(host);
    }),
    host.onDragDelegated("dragover", (t, e) => {
      if (!e.data.hasType(mime)) return;
      const foreign = localDragId() === null;
      if (foreign && !opts.onAdopt) return;
      const id = t.dataOf(ITEM_SEL, "id");
      if (id == null) {
        // The strip's empty space. A foreign item can land there (append at
        // the end) — a local drag keeps the old behavior of ignoring it.
        if (!foreign) return;
        e.preventDefault();
        e.data.setDropEffect("move");
        markDrop(lastItemId(), true);
        return;
      }
      const el = itemEl(host, id);
      if (!el) return;
      e.preventDefault();
      e.data.setDropEffect("move");
      const rect = el.measure();
      const after =
        axis === "y" ? e.y - rect.top > rect.height / 2 : e.x - rect.left > rect.width / 2;
      markDrop(id, after);
    }),
    host.onDragDelegated("dragleave", (_t, e) => {
      // Leaving the strip entirely — not merely crossing onto a child item.
      if (!e.relatedInside()) {
        clearDropIndicators(host);
        pending = null;
      }
    }),
    host.onDragDelegated("drop", (t, e) => {
      if (!e.data.hasType(mime)) return;
      const local = localDragId();
      const foreign = local === null;
      if (foreign && !opts.onAdopt) return;
      e.preventDefault();
      e.stopPropagation();
      const drop = pending ?? { id: t.dataOf(ITEM_SEL, "id"), after: false };
      const srcId = e.data.getData(mime) || local;
      clearDropIndicators(host);
      if (dragId) itemEl(host, dragId)?.removeClass("dragging");
      dragId = null;
      pending = null;
      if (!srcId) return;
      if (foreign) {
        opts.onAdopt?.(srcId, drop.id, drop.after);
        return;
      }
      if (!drop.id || srcId === drop.id) return;
      opts.onReorder(srcId, drop.id, drop.after);
    }),
  ];

  return () => {
    for (const d of disposers) d();
  };
}
