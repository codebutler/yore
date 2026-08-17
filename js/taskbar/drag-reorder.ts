// Shared HTML5 drag-to-reorder for taskbar strips (task buttons + Quick
// Launch). Wires one draggable item: dragstart marks it, dragover paints a
// vertical drop-indicator (the `.drop-before` / `.drop-after` edge line,
// styled in sdk/gui/taskbar.ts — formerly css/yore-taskbar.css) on the half
// of the target the pointer is over, and drop reports (srcId, targetId,
// after) back to the caller's reorder fn. Half-of-target hit-testing makes
// the strip's far end reachable — dropping on the trailing half of the last
// item moves the dragged item to the end (the launcher's old before-only
// logic couldn't move an item rightward at all). A custom MIME per strip
// keeps the drag from colliding with the desktop / VFS drop targets, and
// the split axis follows the taskbar's dock edge so a vertically-docked
// strip tests the top/bottom halves (matching the indicator the CSS flips
// to those edges).

import { isVertical } from "./edge.ts";
import { onElementDragDelegated } from "../../sdk/platform/dom.ts";

// Drop the `.drop-before` / `.drop-after` indicator off every item in the
// strip. `strip` may be null (init order races) — then this is a no-op.
export function clearDropIndicators(strip: Element | null, itemSelector: string) {
  if (!strip) return;
  for (const el of strip.querySelectorAll(
    `${itemSelector}.drop-before, ${itemSelector}.drop-after`,
  )) {
    el.classList.remove("drop-before", "drop-after");
  }
}

/**
 * Wire a single draggable strip item for drag-to-reorder.
 * @param {HTMLElement} el The draggable item.
 * @param {{
 *   strip: () => Element | null,
 *   mime: string,
 *   itemSelector: string,
 *   getId: (el: HTMLElement) => string,
 *   onReorder: (srcId: string, targetId: string, after: boolean) => void,
 * }} opts `strip` is a getter (read lazily so a late-assigned strip ref
 *   isn't captured stale); `mime` is the strip's private drag type;
 *   `itemSelector` matches sibling items for indicator clearing; `getId`
 *   reads an item's stable id; `onReorder` performs the move.
 */
export function wireDragReorder(
  el: HTMLElement,
  opts: {
    strip: () => Element | null;
    mime: string;
    itemSelector: string;
    getId: (el: HTMLElement) => string;
    onReorder: (srcId: string, targetId: string, after: boolean) => void;
  },
) {
  const { strip, mime, itemSelector, getId, onReorder } = opts;
  // The item's own drag events run through the platform delegation seam (the
  // same onElementDragDelegated Tree's rows use) — DOM-free payload/effect/geometry
  // access. `clearDropIndicators` stays a raw strip utility (a querySelectorAll
  // sweep across sibling items, no single-element handle to hang it off).
  const item = el;
  item.setAttribute("draggable", "true");
  onElementDragDelegated(item, "dragstart", (_t, e) => {
    e.data.setData(mime, getId(el));
    e.data.setEffectAllowed("move");
    item.classList.add("dragging");
  });
  onElementDragDelegated(item, "dragend", () => {
    item.classList.remove("dragging");
    clearDropIndicators(strip(), itemSelector);
  });
  onElementDragDelegated(item, "dragover", (_t, e) => {
    if (!e.data.hasType(mime)) return;
    e.preventDefault();
    e.data.setDropEffect("move");
    const rect = item.getBoundingClientRect();
    const after = isVertical()
      ? e.y - rect.top > rect.height / 2
      : e.x - rect.left > rect.width / 2;
    clearDropIndicators(strip(), itemSelector);
    item.classList.toggle("drop-after", after);
    item.classList.toggle("drop-before", !after);
  });
  onElementDragDelegated(item, "dragleave", (_t, e) => {
    // Only clear if leaving the item entirely, not entering a child.
    if (e.relatedInside()) return;
    item.classList.remove("drop-before");
    item.classList.remove("drop-after");
  });
  onElementDragDelegated(item, "drop", (_t, e) => {
    if (!e.data.hasType(mime)) return;
    e.preventDefault();
    e.stopPropagation();
    const srcId = e.data.getData(mime);
    const after = item.classList.contains("drop-after");
    clearDropIndicators(strip(), itemSelector);
    if (!srcId || srcId === getId(el)) return;
    onReorder(srcId, getId(el), after);
  });
}
