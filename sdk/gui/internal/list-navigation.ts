// Roving-selection key policy shared by the single-select list widgets
// (Tree, SelectList). A list is ONE Tab stop; while it holds focus these keys
// move its selection instead of the page, so the widget decides the next
// index and the renderer only scrolls the chosen row into view.

import type { WidgetNode } from "../widget-kernel.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

export type ListNavigationKey = "ArrowUp" | "ArrowDown" | "Home" | "End" | "PageUp" | "PageDown";

export interface ListNavigationSample {
  readonly key: string;
  readonly modifiers: {
    readonly shift: boolean;
    readonly alt: boolean;
    readonly ctrl: boolean;
    readonly meta: boolean;
  };
}

/** Whether the key is a plain press this policy owns. A chord belongs to the
 *  window's shortcuts. A multi-select list reads Shift (extend the range) and
 *  Ctrl/Cmd (move focus only) itself, then asks here with them stripped. */
export function listNavigationKey(sample: ListNavigationSample): ListNavigationKey | null {
  const { shift, alt, ctrl, meta } = sample.modifiers;
  if (shift || alt || ctrl || meta) return null;
  switch (sample.key) {
    case "ArrowUp":
    case "ArrowDown":
    case "Home":
    case "End":
    case "PageUp":
    case "PageDown":
      return sample.key;
    default:
      return null;
  }
}

/** The index a navigation key selects in a list of `count` rows. `current` is
 *  -1 when nothing (visible) is selected: Down/Home/PageDown then start at the
 *  first row and Up/End/PageUp at the last. `page` is the number of rows that
 *  fit in the viewport (at least 1). Returns -1 for an empty list. */
export function listNavigationIndex(
  key: ListNavigationKey,
  current: number,
  count: number,
  page = 1,
): number {
  if (count <= 0) return -1;
  const last = count - 1;
  const step = Math.max(1, Math.floor(page));
  if (current < 0 || current > last) {
    return key === "ArrowDown" || key === "Home" || key === "PageDown" ? 0 : last;
  }
  switch (key) {
    case "ArrowUp":
      return Math.max(0, current - 1);
    case "ArrowDown":
      return Math.min(last, current + 1);
    case "Home":
      return 0;
    case "End":
      return last;
    case "PageUp":
      return Math.max(0, current - step);
    case "PageDown":
      return Math.min(last, current + step);
  }
}

/** Rows per page from a viewport height and one row's height; 1 when either is
 *  unknown (unmounted, or a renderer that reports no geometry). */
export function listPageSize(viewportHeight: number, rowHeight: number): number {
  if (!(viewportHeight > 0) || !(rowHeight > 0)) return 1;
  return Math.max(1, Math.floor(viewportHeight / rowHeight));
}

/** The height a list pages through: the shortest scrolling box among the list
 *  and its ancestors. A list that grows to its content is scrolled by a
 *  container (Help's tree, Cards' list); one given a fixed height scrolls
 *  itself (Terminal's remote picker). Falls back to the list's own height. */
export function listViewportHeight(list: WidgetNode): number {
  let height = Infinity;
  for (let node: WidgetNode | null = list; node; node = node.parent) {
    const overflow = widgetKernel(node).state.layout.overflowY;
    if (overflow === "auto" || overflow === "scroll")
      height = Math.min(height, node.measure().height);
  }
  return Number.isFinite(height) ? height : list.measure().height;
}
