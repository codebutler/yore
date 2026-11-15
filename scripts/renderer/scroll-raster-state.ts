// Experimental eligibility for the scroll-raster fixture, not a production
// damage policy. The enclosing probe still owns the geometry/effect guards.
import { plainEqual } from "../../sdk/platform/renderer/plain-equal.ts";
import { paddingBoxRect } from "../../sdk/platform/renderer/box-geometry.ts";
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

/** Known hazards when translating a rectangle of the *composited window*.
 * Passing this check is not production eligibility: budget, cache lifetime,
 * hit geometry and paint-time effects still belong to the enclosing policy.
 * Be conservative about extents, including siblings painted before the scroll
 * subtree: translucent content can expose those stationary pixels too. */
export function scrollRasterHazard(
  tree: SkiaTree,
  scroller: WidgetId,
  client: Rect,
  extents: ReadonlyMap<WidgetId, PaintExtent>,
  stationary: Rect[],
): { reason: string; id?: WidgetId } | null {
  if (
    tree.workerCanvases.size ||
    tree.drawingCanvases.size ||
    tree.canvasSurfaces.size ||
    tree.videoIds.size ||
    tree.windowMirrors.size
  )
    return { reason: "live surface" };
  const ancestors = new Set<WidgetId>();
  for (let id: WidgetId | null = scroller; id !== null; id = tree.scene.get(id).parent)
    ancestors.add(id);
  const visit = (id: WidgetId, moving: boolean): { reason: string; id: WidgetId } | null => {
    const extent = extents.get(id);
    if (extent === undefined || (extent !== null && !rectsMeet(extent, client))) return null;
    const node = tree.scene.get(id),
      item = tree.layout.get(id),
      style = item.paint;
    if (extent === null) return { reason: "unbounded paint", id };
    if (!moving && !ancestors.has(id)) {
      // A bounded sibling can be repaired at its stationary destination and
      // wherever the copy would carry its old pixels. The whole subtree is
      // covered by this extent; do not collect its children again.
      stationary.push(extent);
      return null;
    }
    if (!moving) {
      const clips = [item.layout.overflowX, item.layout.overflowY].some(
        (value) => value === "hidden" || value === "auto" || value === "scroll",
      );
      const radius = style.radius;
      const rounded =
        typeof radius === "number"
          ? radius > 0
          : radius && Object.values(radius).some((v) => v > 0);
      const box = paddingBoxRect(item.rect, style);
      const content = node.state.content;
      if (
        style.linearGradient ||
        style.repeatingLinearGradient ||
        style.radialGradient ||
        style.texture ||
        style.gridLines ||
        style.ruledLines ||
        style.backgroundInset ||
        style.maskImage ||
        style.backdropBlur ||
        style.edgeStrokes ||
        style.titledFrame ||
        (style.shadows ?? (style.shadow ? [style.shadow] : [])).some((shadow) => shadow.inset) ||
        content.text ||
        content.icon ||
        content.glyph ||
        content.imageSource ||
        content.vectorCanvas ||
        (clips &&
          (rounded ||
            client.left < box.left ||
            client.top < box.top ||
            client.right > box.right ||
            client.bottom > box.bottom))
      )
        return { reason: "stationary pixels", id };
      // Filters and group opacity can change rasterization/quantization at a
      // different layer origin. Root opacity is applied after the cache image.
      if (
        (id !== tree.scene.rootId && style.opacity !== undefined && style.opacity !== 1) ||
        (style.brightness !== undefined && style.brightness !== 1) ||
        (style.saturation !== undefined && style.saturation !== 1)
      )
        return { reason: "stationary effect", id };
    }
    for (const child of tree.scene.paintChildren(id)) {
      const hazard = visit(child, moving || id === scroller);
      if (hazard) return hazard;
    }
    return null;
  };
  return visit(tree.scene.rootId, false);
}

function shift(rect: Rect, top: number): Rect;
function shift(rect: undefined, top: number): undefined;
function shift(rect: Rect | undefined, top: number): Rect | undefined;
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
  const status = { unsupported: false };
  const visit = (id: WidgetId, scrolled: boolean) => {
    if (!tree.layout.has(id)) return;
    const node = tree.scene.get(id),
      item = tree.layout.get(id);
    // Their embedded geometry is not normalized by this experiment.
    if (item.inlineParagraph || item.textWrap) status.unsupported = true;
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
            rect: shift(item.rect, top),
            contentRect: shift(item.contentRect, top),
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
  return status.unsupported ? null : { nodes };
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
