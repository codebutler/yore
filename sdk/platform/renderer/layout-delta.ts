// What a layout worker sends back, and the arithmetic both threads share.
//
// A threaded layout (#1974) is laid out with every scroll offset at zero:
// a scroll moves a scroller's descendants and nothing else, so the main
// thread applies it as a translation when it reads a node (`shiftLaidOut`)
// and the worker never sees a scroll at all. Its deltas then carry only
// what really changed — a hovered tile's style, not 5,000 translated rects.
import { plainEqual } from "./plain-equal.ts";
import type { LaidOutNode } from "./scene-layout.ts";
import type { Rect, WidgetId } from "./types.ts";

/** One completed layout of one window, relative to the one before it. */
export interface LaidOutDelta {
  /** Nodes laid out for the first time, or laid out differently. */
  readonly changed: readonly LaidOutNode[];
  /** Nodes the previous layout had and this one does not. */
  readonly removed: readonly WidgetId[];
  /** Window-body viewports that are new or moved. */
  readonly viewports: readonly (readonly [WidgetId, Rect])[];
  /** Window-body viewports that are gone. */
  readonly removedViewports: readonly WidgetId[];
}

/** The difference between two complete layouts of one scene. */
export function diffLaidOut(
  previous: ReadonlyMap<WidgetId, LaidOutNode>,
  next: ReadonlyMap<WidgetId, LaidOutNode>,
  previousViewports: ReadonlyMap<WidgetId, Rect>,
  nextViewports: ReadonlyMap<WidgetId, Rect>,
): LaidOutDelta {
  const changed: LaidOutNode[] = [];
  for (const [id, node] of next) {
    const before = previous.get(id);
    if (before !== node && (!before || !plainEqual(before, node))) changed.push(node);
  }
  const removed = [...previous.keys()].filter((id) => !next.has(id));
  const viewports: [WidgetId, Rect][] = [];
  for (const [id, rect] of nextViewports) {
    const before = previousViewports.get(id);
    if (!before || !plainEqual(before, rect)) viewports.push([id, rect]);
  }
  const removedViewports = [...previousViewports.keys()].filter((id) => !nextViewports.has(id));
  return { changed, removed, viewports, removedViewports };
}

export function shiftRect(rect: Rect, dx: number, dy: number): Rect {
  return {
    ...rect,
    left: rect.left + dx,
    right: rect.right + dx,
    top: rect.top + dy,
    bottom: rect.bottom + dy,
  };
}

/** A laid-out node moved by (dx, dy), as `SceneLayout` places a box whose
 *  scrolling ancestors are scrolled: every rect moves, and its paint
 *  transform keeps its origin on the box. Wrap bands are relative to the
 *  text box and stay. */
export function shiftLaidOut(node: LaidOutNode, dx: number, dy: number): LaidOutNode {
  if (dx === 0 && dy === 0) return node;
  const [a, b, c, d, e, f] = node.transform;
  return {
    ...node,
    rect: shiftRect(node.rect, dx, dy),
    contentRect: shiftRect(node.contentRect, dx, dy),
    ...(node.checkRect ? { checkRect: shiftRect(node.checkRect, dx, dy) } : {}),
    ...(node.textRect ? { textRect: shiftRect(node.textRect, dx, dy) } : {}),
    ...(node.textClipRect ? { textClipRect: shiftRect(node.textClipRect, dx, dy) } : {}),
    transform: [a, b, c, d, e + dx - a * dx - c * dy, f + dy - b * dx - d * dy],
  };
}

/**
 * How far `id`'s box moves for its scrolling ancestors: the sum of their
 * offsets, negated. `SceneLayout` places a child at its parent's position
 * minus the parent's scroll offset, so a node moves with every strict
 * ancestor's offset (its own offset moves only its children).
 */
export function scrollShift(
  id: WidgetId,
  parent: (id: WidgetId) => WidgetId | null,
  offset: (id: WidgetId) => { readonly left: number; readonly top: number } | undefined,
): { dx: number; dy: number } {
  let dx = 0,
    dy = 0;
  for (let current = parent(id); current !== null; current = parent(current)) {
    const scroll = offset(current);
    if (!scroll) continue;
    dx -= scroll.left;
    dy -= scroll.top;
  }
  return { dx, dy };
}
