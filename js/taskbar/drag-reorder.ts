// Shared HTML5 drag-to-reorder for taskbar strips (task buttons + Quick
// Launch). Wires one draggable item: dragstart marks it, dragover paints a
// vertical drop-indicator (the `.drop-before` / `.drop-after` edge line,
// styled in sdk/gui/taskbar.ts — formerly css/cb-taskbar.css) on the half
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
  el.draggable = true;
  el.addEventListener("dragstart", (ev) => {
    if (!ev.dataTransfer) return;
    ev.dataTransfer.setData(mime, getId(el));
    ev.dataTransfer.effectAllowed = "move";
    el.classList.add("dragging");
  });
  el.addEventListener("dragend", () => {
    el.classList.remove("dragging");
    clearDropIndicators(strip(), itemSelector);
  });
  el.addEventListener("dragover", (ev) => {
    if (!ev.dataTransfer || !ev.dataTransfer.types.includes(mime)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
    const rect = el.getBoundingClientRect();
    const after = isVertical()
      ? ev.clientY - rect.top > rect.height / 2
      : ev.clientX - rect.left > rect.width / 2;
    clearDropIndicators(strip(), itemSelector);
    el.classList.toggle("drop-after", after);
    el.classList.toggle("drop-before", !after);
  });
  el.addEventListener("dragleave", (ev) => {
    // Only clear if leaving the item entirely, not entering a child.
    if (el.contains(ev.relatedTarget as Node | null)) return;
    el.classList.remove("drop-before", "drop-after");
  });
  el.addEventListener("drop", (ev) => {
    if (!ev.dataTransfer || !ev.dataTransfer.types.includes(mime)) return;
    ev.preventDefault();
    ev.stopPropagation();
    const srcId = ev.dataTransfer.getData(mime);
    const after = el.classList.contains("drop-after");
    clearDropIndicators(strip(), itemSelector);
    if (!srcId || srcId === getId(el)) return;
    onReorder(srcId, getId(el), after);
  });
}
