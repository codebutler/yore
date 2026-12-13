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
import type { RetainedScene, SceneNode } from "./retained-scene.ts";
import type { PaintState, Rect, WidgetId } from "./types.ts";
import { GLYPH_DEFAULTS, glyphBadge, glyphIconLayers } from "./glyph-layout.ts";
import { ANIMATION_FRAMES, type LoopAnimation } from "./animation-frames.ts";
import { paintsInsideBox } from "./own-paint.ts";

/** A node's painted extent: a rect, `null` when it cannot be bounded, and
 *  absent when it paints nothing (not laid out, hidden, not visible). */
export type PaintExtent = Rect | null;

/** What a partial paint repaints: the damaged rect, and each node's extent
 *  (absent: the node paints nothing). */
export interface PaintCull {
  readonly rect: Rect;
  extent(id: WidgetId): PaintExtent | undefined;
  /** Scroll-free extents map matching `layout.scrollOffsets`, avoiding per-node
   *  scroll-shift walks and rect allocations during culling. */
  readonly scrollFreeExtents?: ReadonlyMap<WidgetId, PaintExtent>;
  /** Sparse child candidates, in paint order, when a cached index exists. */
  children?(id: WidgetId): readonly WidgetId[] | null;
  /** The rect holds every node the painter last reported animating (a
   *  display list repainting only its animating nodes): the paint settles
   *  control transitions as a full paint does, so one that ends on the
   *  clock stops the painter animating. A partial paint without it leaves
   *  the state of nodes it did not visit alone, and the flags only gain. */
  readonly settlesAnimation?: boolean;
}

/** Antialiasing and glyph overhang at a box's edge. */
const EDGE = 2;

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
function overhang(style: PaintState): number {
  let by = EDGE;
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

/** A node's own extent: exactly its box when nothing it draws can pass
 * its edge (`paintsInsideBox`), else its box with the edge pad and what
 * draws outside it. Glyph metrics are independent of the widget's layout
 * size. Use the same layer rectangles as paint, including filters and
 * badges, before propagating the extent through parents. Raster glyphs are
 * clipped to the content box. */
function boundedOwnExtent(node: SceneNode, item: LaidOutNode): Rect {
  if (paintsInsideBox(node, item)) return item.rect;
  let extent = expand(item.rect, overhang(item.paint));
  const glyph = node.state.content.glyph;
  if (node.kind !== "icon" || !glyph) return extent;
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

const clips = (value: string | undefined): boolean =>
  value === "hidden" || value === "auto" || value === "scroll";

/** Whether the painter clips this node's children to its box. */
function clipsChildren(layout: { overflowX?: string; overflowY?: string }): boolean {
  return clips(layout.overflowX) || clips(layout.overflowY);
}

/** What a scroll-free child extent reaches through a clip that may be
 *  scrolled: on each clipped axis the clip's whole span, since where the
 *  content shows inside it depends on the scroll offset; on an axis that
 *  does not clip, the child's own span. An overestimate costs a visit,
 *  never a missed pixel, and it holds at every offset. */
function clipReach(reach: Rect | null, clip: Rect, clipX: boolean, clipY: boolean): Rect {
  if (reach === null || (clipX && clipY)) return clip;
  const left = clipX ? clip.left : reach.left,
    right = clipX ? clip.right : reach.right,
    top = clipY ? clip.top : reach.top,
    bottom = clipY ? clip.bottom : reach.bottom;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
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
    : boundedOwnExtent(node, item);
}

/** `ownPaintExtent` as if nothing were scrolled (`scrollFreePaintExtents`). */
export function ownScrollFreePaintExtent(
  scene: RetainedScene,
  layout: ScrollFreeLayout,
  id: WidgetId,
): PaintExtent | undefined {
  if (!scene.has(id) || !layout.has(id)) return undefined;
  const node = scene.get(id),
    item = layout.scrollFree(id),
    style = item.paint;
  if (item.layout.hidden || style.visibility === "hidden") return undefined;
  return !identity(item.transform) || style.animation !== undefined
    ? null
    : boundedOwnExtent(node, item);
}

/** Walk `from`'s subtree, returning its extent and recording each node's in
 *  `record` when given. `still` names the nodes whose own animation is left
 *  out (`animatedPaintExtent` bounds their motion itself). `unboundedAbove`:
 *  an ancestor of `from` moves (a transform or an animation). */
function walkExtents(
  scene: RetainedScene,
  layout: ExtentReads,
  from: WidgetId,
  record?: Map<WidgetId, PaintExtent>,
  still?: WidgetId | ReadonlySet<WidgetId>,
  unboundedAbove = false,
): PaintExtent | undefined {
  const isStill = (id: WidgetId): boolean =>
    still === undefined ? false : typeof still === "number" ? id === still : still.has(id);
  const visit = (id: WidgetId, unbounded: boolean): PaintExtent | undefined => {
    if (!layout.has(id)) return undefined;
    const item = layout.get(id),
      style = item.paint;
    if (item.layout.hidden || style.visibility === "hidden") return undefined;
    // A transform or an animation moves everything under it.
    const moved =
      unbounded || !identity(item.transform) || (style.animation !== undefined && !isStill(id));
    const extent = combineExtent(scene, layout, id, item, moved, visit);
    record?.set(id, extent);
    return extent;
  };
  return visit(from, unboundedAbove);
}

/** One node's extent: its own (null when `moved`) with each child's `reach`
 *  (`reach(child, moved)`: the child's extent, absent when it paints nothing)
 *  through the window body's viewport and the node's clip. */
function combineExtent(
  scene: RetainedScene,
  layout: ExtentReads,
  id: WidgetId,
  item: LaidOutNode,
  moved: boolean,
  reach: (child: WidgetId, moved: boolean) => PaintExtent | undefined,
): PaintExtent {
  const node = scene.get(id);
  const free = layout.scrollFree;
  let extent: PaintExtent = moved ? null : boundedOwnExtent(node, item);
  const clip = clipsChildren(item.layout) ? item.rect : undefined;
  const body = frameBodyOf(scene, id);
  for (const child of scene.paintChildren(id)) {
    let childReach = reach(child, moved);
    if (childReach === undefined) continue;
    if (child === body) {
      const viewport = layout.windowBodyViewport(child);
      childReach = free
        ? clipReach(childReach, viewport, true, true)
        : childReach === null
          ? viewport
          : (intersect(childReach, viewport) ?? undefined);
      if (childReach === undefined) continue;
    }
    if (clip) {
      childReach = free
        ? clipReach(childReach, clip, clips(item.layout.overflowX), clips(item.layout.overflowY))
        : childReach === null
          ? clip
          : (intersect(childReach, clip) ?? undefined);
      if (childReach === undefined) continue;
    }
    if (extent !== null) extent = childReach === null ? null : unionRects(extent, childReach);
  }
  // Inside a transform nothing is bounded (`extent` stayed null), and its
  // parent cannot bound it either unless the parent clips.
  return extent;
}

/** What an extent walk reads of a layout: where the painter places each
 *  node, or (`scrollFree`) every node as if nothing were scrolled. */
interface ExtentReads {
  readonly scrollFree: boolean;
  has(id: WidgetId): boolean;
  get(id: WidgetId): LaidOutNode;
  windowBodyViewport(id: WidgetId): Rect;
}

function placedReads(layout: LaidOutScene): ExtentReads {
  return {
    scrollFree: false,
    has: (id) => layout.has(id),
    get: (id) => layout.get(id),
    windowBodyViewport: (id) => layout.windowBodyViewport(id),
  };
}

/** A layout that also keeps its boxes as if nothing were scrolled. */
export interface ScrollFreeLayout extends LaidOutScene {
  scrollFree(id: WidgetId): LaidOutNode;
  scrollFreeViewport(id: WidgetId): Rect;
  scrollShift(id: WidgetId): { dx: number; dy: number };
}

/** Every painted node's extent, in the painter's (window) coordinates. */
export function paintExtents(
  scene: RetainedScene,
  layout: LaidOutScene,
): Map<WidgetId, PaintExtent> {
  const extents = new Map<WidgetId, PaintExtent>();
  if (scene.has(scene.rootId)) walkExtents(scene, placedReads(layout), scene.rootId, extents);
  return extents;
}

/**
 * Every painted node's extent as if nothing were scrolled, which a scroll
 * leaves as it is: the window's cached raster keeps these between frames,
 * so a scroll step recomputes none. A clip's subtree reaches the clip's
 * whole span on each clipped axis (`clipReach`). `placeExtent` moves one to
 * where the painter draws it at the current offsets.
 */
export function scrollFreePaintExtents(
  scene: RetainedScene,
  layout: ScrollFreeLayout,
): ScrollFreeExtents {
  const extents = new Map<WidgetId, PaintExtent>();
  if (scene.has(scene.rootId)) walkExtents(scene, scrollFreeReads(layout), scene.rootId, extents);
  return new ScrollFreeExtents(extents);
}

function scrollFreeReads(layout: ScrollFreeLayout): ExtentReads {
  return {
    scrollFree: true,
    has: (id) => layout.has(id),
    get: (id) => layout.scrollFree(id),
    windowBodyViewport: (id) => layout.scrollFreeViewport(id),
  };
}

/**
 * `scrollFreePaintExtents` brought up to date from `previous` after the
 * nodes in `dirty` changed: their state, their children, or their laid-out
 * box, or they came or went. A windowed list's turnover recomputes the rows
 * that came and the ancestors they reach, not the window (#2026). Each dirty
 * node is recomputed from its children's extents, deepest first; one that is
 * new, moves, or was unbounded walks its whole subtree; then each ancestor
 * is recomputed from its children once. A node that left, or is hidden or
 * under a hidden ancestor, loses its entry with its subtree's. The result
 * equals a fresh walk. `touched` names every entry set or removed.
 */
export function updateScrollFreePaintExtents(
  scene: RetainedScene,
  layout: ScrollFreeLayout,
  previous: ScrollFreeExtents,
  dirty: Iterable<WidgetId>,
): { extents: ScrollFreeExtents; touched: Set<WidgetId> } {
  const reads = scrollFreeReads(layout);
  const map = new Map(previous.map);
  const touched = new Set<WidgetId>();
  const drop = (id: WidgetId): void => {
    if (map.delete(id)) touched.add(id);
    if (!scene.has(id)) return;
    for (const child of scene.get(id).children)
      if (scene.has(child) && scene.get(child).parent === id) drop(child);
  };
  const moves = (id: WidgetId): boolean => {
    const item = reads.get(id);
    return !identity(item.transform) || item.paint.animation !== undefined;
  };
  const paints = (id: WidgetId): boolean => {
    if (!reads.has(id)) return false;
    const item = reads.get(id);
    return !item.layout.hidden && item.paint.visibility !== "hidden";
  };
  /** Its depth and whether an ancestor moves, or null when it is not
   *  attached or something above it paints nothing. */
  const place = (id: WidgetId): { depth: number; movedAbove: boolean } | null => {
    let depth = 0,
      movedAbove = false;
    for (let at = scene.get(id).parent; ; depth++) {
      if (at === null) return id === scene.rootId ? { depth: 0, movedAbove: false } : null;
      if (!scene.has(at) || !paints(at)) return null;
      if (moves(at)) movedAbove = true;
      if (at === scene.rootId) return { depth: depth + 1, movedAbove };
      at = scene.get(at).parent;
    }
  };
  const work = new Map<WidgetId, { depth: number; movedAbove: boolean; dirty: boolean }>();
  for (const id of dirty) {
    if (work.get(id)?.dirty) continue;
    const at = scene.has(id) ? place(id) : null;
    if (at !== null && paints(id)) work.set(id, { ...at, dirty: true });
    else drop(id);
    // Detached, or under something that paints nothing: no ancestor shows it
    // (one it left is in the scene log itself).
    if (at === null) continue;
    // Its ancestors take its new extent, or its absence, into their own.
    for (let up = scene.get(id).parent; up !== null && !work.has(up); up = scene.get(up).parent) {
      const above = place(up);
      if (above === null) break;
      work.set(up, { ...above, dirty: false });
    }
  }
  const ordered = [...work].sort((a, b) => b[1].depth - a[1].depth);
  for (const [id, { movedAbove, dirty: changed }] of ordered) {
    const before = map.get(id);
    if (changed && (movedAbove || before === undefined || before === null || moves(id))) {
      drop(id);
      const record = new Map<WidgetId, PaintExtent>();
      walkExtents(scene, reads, id, record, undefined, movedAbove);
      for (const [each, extent] of record) {
        map.set(each, extent);
        touched.add(each);
      }
      continue;
    }
    const extent = combineExtent(
      scene,
      reads,
      id,
      reads.get(id),
      movedAbove || moves(id),
      (child) => map.get(child),
    );
    if (before === undefined || extent === null || before === null || !sameRect(before, extent))
      touched.add(id);
    map.set(id, extent);
  }
  return { extents: new ScrollFreeExtents(map), touched };
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

/** Painted extents as if nothing were scrolled (`scrollFreePaintExtents`).
 *  A class of its own so that no reader takes one for window coordinates:
 *  each read says at which offsets it places the extent. */
export class ScrollFreeExtents {
  constructor(readonly map: Map<WidgetId, PaintExtent>) {}
  /** `id`'s extent moved by `shift` (its scrolling ancestors' offsets,
   *  negated): where it paints at those offsets. */
  placed(id: WidgetId, shift: { dx: number; dy: number }): PaintExtent | undefined {
    return placeExtent(this.map.get(id), shift);
  }
}

/** A scroll-free extent moved by `shift`. */
export function placeExtent(
  extent: PaintExtent | undefined,
  shift: { dx: number; dy: number },
): PaintExtent | undefined {
  if (!extent || (shift.dx === 0 && shift.dy === 0)) return extent;
  return {
    left: extent.left + shift.dx,
    right: extent.right + shift.dx,
    top: extent.top + shift.dy,
    bottom: extent.bottom + shift.dy,
    width: extent.width,
    height: extent.height,
  };
}

/** Where the root paints, with everything under it, while the `animating`
 *  nodes run their loop animations: their motion over the whole loop
 *  (`animatedPaintExtent`) instead of an unbounded subtree. `null` when it
 *  cannot be bounded; absent when the root paints nothing. A display list
 *  drawn around its animating nodes presents within this. */
export function animatedRootExtent(
  scene: RetainedScene,
  layout: LaidOutScene & { windowBodyViewport(id: WidgetId): Rect },
  animating: ReadonlySet<WidgetId>,
): PaintExtent | undefined {
  if (!scene.has(scene.rootId)) return undefined;
  let extent = walkExtents(scene, placedReads(layout), scene.rootId, undefined, animating);
  for (const id of animating) {
    if (extent === null) return null;
    const reach = animatedPaintExtent(scene, layout, id);
    if (reach === undefined) continue;
    if (reach === null) return null;
    extent = extent === undefined ? reach : unionRects(extent, reach);
  }
  return extent;
}

/** Below this the perspective divide of a `y` spin is too close to a pole
 *  to bound usefully. */
const SPIN_Y_MIN_W = 0.5;

/** Where a looping animation can move `extent` (its node's subtree, still)
 *  over its whole loop, as the painter applies it about `rect` (the node's
 *  box): the animation-frames table's scale and shift, a spin's turn.
 *  `null` when it cannot be bounded. */
function animationReach(animation: LoopAnimation, rect: Rect, extent: Rect): PaintExtent {
  const cx = (rect.left + rect.right) / 2,
    cy = (rect.top + rect.bottom) / 2;
  // How far the still extent reaches from the centre the motion is about.
  const a = Math.max(cx - extent.left, extent.right - cx),
    b = Math.max(cy - extent.top, extent.bottom - cy);
  const around = (halfWidth: number, halfHeight: number): Rect =>
    unionRects(
      extent,
      expand(
        {
          left: cx - halfWidth,
          top: cy - halfHeight,
          right: cx + halfWidth,
          bottom: cy + halfHeight,
          width: halfWidth * 2,
          height: halfHeight * 2,
        },
        EDGE,
      ),
    );
  switch (animation.kind) {
    case "pulse":
    case "background-pulse":
      return extent;
    case "attention": {
      const scale = Math.max(1, ...ANIMATION_FRAMES.attention.scale);
      return scale === 1 ? extent : around(a * scale, b * scale);
    }
    case "marquee": {
      // Shifted left by up to half the box's width (animationSample).
      const shift = rect.width / 2;
      return unionRects(extent, {
        ...extent,
        left: extent.left - shift,
        right: extent.right - shift,
      });
    }
    case "spin": {
      if (animation.axis === "z") {
        const radius = Math.hypot(a, b);
        return around(radius, radius);
      }
      // spinMatrix: x' = cos θ·u / w, y' = (sin θ·sin t·u + cos t·v) / w,
      // w = 1 + (sin θ·cos t·u − sin t·v) / p, for |u| ≤ a, |v| ≤ b.
      const tilt = (animation.tiltXDegrees * Math.PI) / 180;
      const sinT = Math.abs(Math.sin(tilt)),
        cosT = Math.abs(Math.cos(tilt));
      const w = 1 - (a * cosT + b * sinT) / animation.perspective;
      if (!(w > SPIN_Y_MIN_W)) return null;
      return around(a / w, (a * sinT + b * cosT) / w);
    }
  }
}

/** Where an animating node can paint, with everything under it, over its
 *  whole animation loop, in the painter's coordinates: its subtree's extent
 *  with its own animation's motion added. A display list repaints only this
 *  while the node animates. `null` when it cannot be bounded (a transform
 *  or animation on an ancestor, or on a descendant); absent when the node
 *  paints nothing. */
export function animatedPaintExtent(
  scene: RetainedScene,
  layout: LaidOutScene & { windowBodyViewport(id: WidgetId): Rect },
  id: WidgetId,
): PaintExtent | undefined {
  if (!scene.has(id) || !layout.has(id)) return undefined;
  for (
    let parent = scene.get(id).parent;
    parent !== null && scene.has(parent);
    parent = scene.get(parent).parent
  ) {
    if (!layout.has(parent)) return undefined;
    const item = layout.get(parent);
    if (item.layout.hidden || item.paint.visibility === "hidden") return undefined;
    if (!identity(item.transform) || item.paint.animation !== undefined) return null;
  }
  const still = walkExtents(scene, placedReads(layout), id, undefined, id);
  if (!still) return still;
  const item = layout.get(id);
  return item.paint.animation ? animationReach(item.paint.animation, item.rect, still) : still;
}
