// Where each node paints, with everything under it (#2026). A window whose
// cached raster needs one node repainted (a caret blinked, a mask arrived)
// repaints only the damaged rect, and the painter skips every subtree whose
// extent misses it. An extent must hold every pixel the painter can touch
// for the node and its descendants: its box, what draws outside the box
// (shadows, outlines, a check control's focus ring), and its descendants
// unless the node clips them. Anything the extent cannot bound — a transform
// or an animation on the node or an ancestor — is unbounded, and a repaint
// that needs it repaints the whole window.

import type { LaidOutNode, LaidOutScene } from "./scene-layout.ts";
import type { RetainedScene } from "./retained-scene.ts";
import type { GlyphState, PaintState, Rect, WidgetId } from "./types.ts";
import { GLYPH_DEFAULTS, glyphBadge, glyphIconLayers } from "./glyph-layout.ts";

/** A node's painted extent: a rect, `null` when it cannot be bounded, and
 *  absent when it paints nothing (not laid out, hidden, not visible). */
export type PaintExtent = Rect | null;

/** What a partial paint repaints: the damaged rect, and each node's extent
 *  (absent: the node paints nothing). */
export interface PaintCull {
  readonly rect: Rect;
  extent(id: WidgetId): PaintExtent | undefined;
  /** Sparse child candidates, in paint order, when a cached index exists. */
  children?(id: WidgetId): readonly WidgetId[] | null;
}

/** Antialiasing and glyph overhang at a box's edge. */
const EDGE = 2;
/** A check or radio control's focus outline, sized at paint time. */
const CHECK_RING = 6;

function expand(rect: Rect, by: number): Rect {
  return {
    left: rect.left - by,
    top: rect.top - by,
    right: rect.right + by,
    bottom: rect.bottom + by,
    width: rect.width + by * 2,
    height: rect.height + by * 2,
  };
}

export function unionRects(a: Rect, b: Rect): Rect {
  const left = Math.min(a.left, b.left),
    top = Math.min(a.top, b.top),
    right = Math.max(a.right, b.right),
    bottom = Math.max(a.bottom, b.bottom);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function intersect(a: Rect, b: Rect): Rect | undefined {
  const left = Math.max(a.left, b.left),
    top = Math.max(a.top, b.top),
    right = Math.min(a.right, b.right),
    bottom = Math.min(a.bottom, b.bottom);
  return right > left && bottom > top
    ? { left, top, right, bottom, width: right - left, height: bottom - top }
    : undefined;
}

export function rectsMeet(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** How far a node paints outside its box. */
function overhang(kind: string, style: PaintState): number {
  let by = EDGE;
  if (kind === "checkbox" || kind === "radio") by = Math.max(by, CHECK_RING);
  const outline = style.outline;
  if (outline && outline !== "none")
    by = Math.max(by, EDGE + Math.max(0, outline.offset + outline.width));
  const shadows = style.shadows ?? (style.shadow ? [style.shadow] : []);
  for (const shadow of shadows) {
    if (shadow.inset) continue;
    by = Math.max(
      by,
      EDGE +
        Math.abs(shadow.offsetX) +
        Math.abs(shadow.offsetY) +
        Math.max(0, shadow.spread) +
        // A blur of sigma blur/2 reaches about three sigmas.
        Math.max(0, shadow.blur) * 2,
    );
  }
  return by;
}

/** Glyph metrics are independent of the widget's layout size. Use the same
 * layer rectangles as paint, including filters and badges, before propagating
 * the extent through parents. Raster glyphs are clipped to the content box. */
function boundedOwnExtent(kind: string, item: LaidOutNode, glyph?: GlyphState): Rect {
  let extent = expand(item.rect, overhang(kind, item.paint));
  if (kind !== "icon" || !glyph) return extent;
  for (const layer of glyphIconLayers(glyph, item.contentRect)) {
    let margin = EDGE;
    if (layer.role === "base" && glyph.shadow)
      margin += Math.abs(GLYPH_DEFAULTS.shadowOffset) + Math.ceil(3 * GLYPH_DEFAULTS.shadowBlur);
    if (layer.role === "overlay") margin += GLYPH_DEFAULTS.overlayHalo;
    extent = unionRects(extent, expand(layer.rect, margin));
  }
  const badge = glyphBadge(glyph, item.contentRect);
  if (badge) {
    extent = unionRects(extent, expand(badge.box, EDGE));
    if (badge.kind === "syncing") {
      // Its square symbol rotates independently of the node's transform.
      const reach = ((Math.SQRT2 - 1) * badge.symbol.width) / 2;
      extent = unionRects(extent, expand(badge.symbol, EDGE + reach));
    }
  }
  return extent;
}

function identity(transform: readonly number[]): boolean {
  return (
    transform[0] === 1 &&
    transform[1] === 0 &&
    transform[2] === 0 &&
    transform[3] === 1 &&
    transform[4] === 0 &&
    transform[5] === 0
  );
}

/** Whether the painter clips this node's children to its box. */
function clipsChildren(layout: { overflowX?: string; overflowY?: string }): boolean {
  const clips = (value: string | undefined) =>
    value === "hidden" || value === "auto" || value === "scroll";
  return clips(layout.overflowX) || clips(layout.overflowY);
}

/** The application window's one body, which the painter clips to its
 *  viewport. */
function frameBodyOf(scene: RetainedScene, id: WidgetId): WidgetId | undefined {
  const node = scene.get(id);
  if (node.kind !== "application-window") return undefined;
  const bodies = node.children.filter(
    (child) => scene.get(child).kind === "window-body" && scene.get(child).parent === id,
  );
  return bodies.length === 1 ? bodies[0] : undefined;
}

/** A node's own paint before accounting for descendants. Used by incremental
 * window damage; old subtree extents supply unchanged children. */
export function ownPaintExtent(
  scene: RetainedScene,
  layout: LaidOutScene,
  id: WidgetId,
): PaintExtent | undefined {
  if (!scene.has(id) || !layout.has(id)) return undefined;
  const node = scene.get(id),
    item = layout.get(id),
    style = item.paint;
  if (item.layout.hidden || style.visibility === "hidden") return undefined;
  return !identity(item.transform) || style.animation !== undefined
    ? null
    : boundedOwnExtent(node.kind, item, node.state.content.glyph);
}

/** Every painted node's extent, in the painter's (window) coordinates. */
export function paintExtents(
  scene: RetainedScene,
  layout: LaidOutScene & { windowBodyViewport(id: WidgetId): Rect },
): Map<WidgetId, PaintExtent> {
  const extents = new Map<WidgetId, PaintExtent>();
  const visit = (id: WidgetId, unbounded: boolean): PaintExtent | undefined => {
    if (!layout.has(id)) return undefined;
    const node = scene.get(id),
      item = layout.get(id),
      style = item.paint;
    if (item.layout.hidden || style.visibility === "hidden") return undefined;
    // A transform or an animation moves everything under it.
    const moved = unbounded || !identity(item.transform) || style.animation !== undefined;
    let extent: PaintExtent = moved
      ? null
      : boundedOwnExtent(node.kind, item, node.state.content.glyph);
    const clip = clipsChildren(item.layout) ? item.rect : undefined;
    const body = frameBodyOf(scene, id);
    for (const child of scene.paintChildren(id)) {
      let reach = visit(child, moved);
      if (reach === undefined) continue;
      if (child === body) {
        const viewport = layout.windowBodyViewport(child);
        reach = reach === null ? viewport : (intersect(reach, viewport) ?? undefined);
        if (reach === undefined) continue;
      }
      if (clip) {
        reach = reach === null ? clip : (intersect(reach, clip) ?? undefined);
        if (reach === undefined) continue;
      }
      if (extent !== null) extent = reach === null ? null : unionRects(extent, reach);
    }
    // Inside a transform nothing is bounded (`extent` stayed null), and its
    // parent cannot bound it either unless the parent clips.
    extents.set(id, extent);
    return extent;
  };
  if (scene.has(scene.rootId)) visit(scene.rootId, false);
  return extents;
}
