// Experimental eligibility for the scroll-raster fixture, not a production
// damage policy. The enclosing probe still owns the geometry/effect guards.
import { plainEqual } from "../../sdk/platform/renderer/plain-equal.ts";
import { rectsMeet, type PaintExtent } from "../../sdk/platform/renderer/paint-extent.ts";
import type { SkiaTree } from "../../sdk/platform/renderer/skia-renderer.ts";
import type { LaidOutNode } from "../../sdk/platform/renderer/scene-layout.ts";
import type { SceneNode } from "../../sdk/platform/renderer/retained-scene.ts";
import type { Rect, WidgetId } from "../../sdk/platform/renderer/types.ts";

interface NodeState {
  kind: SceneNode["kind"];
  parent: WidgetId | null;
  state: SceneNode["state"];
  children: readonly WidgetId[];
  layout: LaidOutNode;
  extent: PaintExtent | undefined;
  scrolled: boolean;
  mask: unknown;
}
export interface ScrollRasterState {
  nodes: Map<WidgetId, NodeState>;
}

function shift(rect: Rect | undefined, top: number): Rect | undefined {
  return rect && { ...rect, top: rect.top + top, bottom: rect.bottom + top };
}

/** Save content coordinates for the moving subtree, window coordinates for
 * everything else. Layout/state objects are immutable; copy child lists. */
export function captureScrollRasterState(
  tree: SkiaTree,
  scroller: WidgetId,
  top: number,
  extents: ReadonlyMap<WidgetId, PaintExtent>,
): ScrollRasterState | null {
  if (tree.scene.size > 5000) return null;
  const nodes = new Map<WidgetId, NodeState>();
  let unsupported = false;
  const visit = (id: WidgetId, scrolled: boolean) => {
    if (!tree.layout.has(id)) return;
    const node = tree.scene.get(id),
      item = tree.layout.get(id);
    // Their embedded geometry is not normalized by this experiment.
    if (item.inlineParagraph || item.textWrap) unsupported = true;
    const source = tree.maskSources.get(id);
    const extent = extents.get(id);
    nodes.set(id, {
      kind: node.kind,
      parent: node.parent,
      state: node.state,
      children: [...tree.scene.paintChildren(id)],
      layout: scrolled
        ? {
            ...item,
            rect: shift(item.rect, top)!,
            contentRect: shift(item.contentRect, top)!,
            checkRect: shift(item.checkRect, top),
            textRect: shift(item.textRect, top),
            textClipRect: shift(item.textClipRect, top),
          }
        : item,
      extent: scrolled && extent ? shift(extent, top) : extent,
      scrolled,
      mask: source ? tree.masks.cache.ready.get(source)?.mask : undefined,
    });
    for (const child of node.children) visit(child, scrolled || id === scroller);
  };
  visit(tree.scene.rootId, false);
  return unsupported ? null : { nodes };
}

function keptOrder(before: readonly WidgetId[], after: readonly WidgetId[]): boolean {
  if (before.length === after.length && before.every((id, i) => id === after[i])) return true;
  const a = new Set(before),
    b = new Set(after);
  const keptBefore = before.filter((id) => b.has(id));
  const keptAfter = after.filter((id) => a.has(id));
  return keptBefore.length === keptAfter.length && keptBefore.every((id, i) => id === keptAfter[i]);
}

/** Reject changes that could alter copied pixels, or stationary chrome.
 * Children added/removed outside the overlap are checked individually; only
 * the order of retained children matters on their unchanged parent. */
export function scrollRasterChange(
  before: ScrollRasterState | null,
  after: ScrollRasterState | null,
  overlap: Rect,
  invalidated: ReadonlySet<WidgetId>,
): { reason: string | null; ignored: number; id?: WidgetId } {
  if (!before || !after) return { reason: "snapshot", ignored: 0 };
  let ignored = 0;
  const outside = (node: NodeState | undefined) =>
    !node ||
    (node.scrolled &&
      node.extent !== null &&
      (node.extent === undefined || !rectsMeet(node.extent, overlap)));
  for (const id of new Set([...before.nodes.keys(), ...after.nodes.keys(), ...invalidated])) {
    const a = before.nodes.get(id),
      b = after.nodes.get(id);
    if (
      !invalidated.has(id) &&
      a &&
      b &&
      a.kind === b.kind &&
      a.parent === b.parent &&
      a.scrolled === b.scrolled &&
      a.mask === b.mask &&
      plainEqual(a.state, b.state) &&
      plainEqual(a.layout, b.layout) &&
      keptOrder(a.children, b.children)
    )
      continue;
    if (!outside(a) || !outside(b)) return { reason: "changed pixels", ignored, id };
    ignored++;
  }
  return { reason: null, ignored };
}
