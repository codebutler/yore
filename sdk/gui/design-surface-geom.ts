// Pure DesignSurface values. All coordinates and grid steps are surface CSS pixels.
// Array arguments are the selection, in selection order. Unselectable/locked/
// hidden items never participate in edits; resizable:false additionally skips sizing.
// Unchanged items retain identity (including extra caller-owned fields).
import { requiredValue } from "./internal/invariant.ts";
import type { SizingMode } from "./sizing.ts";
import { snapToCell } from "./internal/drag-math.ts";
import { itemAt } from "../std/array.ts";

/** A size, in pixels. */
export interface DesignSize {
  /** The width, in pixels. */
  width: number;
  /** The height, in pixels. */
  height: number;
}

/** A rectangle, in pixels, in its parent's frame. */
export interface DesignRect extends DesignSize {
  /** The left edge. */
  x: number;
  /** The top edge. */
  y: number;
}

/** One item on a design surface: where it is and how it may be edited. */
export interface DesignItem extends DesignRect {
  /** The item's id: what the surface's events report. */
  id: string;
  /** What the item's widget was built from, when that can change: a new
   *  key (a different object in the slot) asks for a new widget; the same
   *  key keeps the widget while the item moves and resizes. */
  contentKey?: string;
  /** The narrowest a resize may make it. */
  minWidth?: number;
  /** The shortest a resize may make it. */
  minHeight?: number;
  /** Whether it shows resize handles. Default true. */
  resizable?: boolean;
  /** Whether a click or a marquee selects it. Default true. */
  selectable?: boolean;
  /** Selectable but never moved or resized. */
  locked?: boolean;
  /** Not drawn, not hit and never edited on the surface, yet it may stay
   *  in the selection: another view (an outline) can still select it. */
  hidden?: boolean;
  /** The container item this one sits in. Its x/y are then relative to that
   *  item's top-left, it is drawn inside it (clipped to it), and it moves and
   *  hides with it. A missing, unknown or cyclic parent means the surface. */
  parent?: string;
  /** Which of its container's named child containers it sits in
   *  (`itemSlot`: a split's pane); x/y are then in that slot's frame. A
   *  slot the container has not registered means its first. */
  slot?: string;
  /** Items can be drawn into this one and dropped onto it (a frame). */
  container?: boolean;
  /** A container whose children FLOW (a row or column box) instead of
   *  sitting at their x/y. Needs `container`. */
  flow?: DesignFlow;
  /** How each axis is sized (sdk/gui/sizing.ts): Fixed uses width/height;
   *  Hug is the content's size, measured; Fill takes its flow container's
   *  space (a share along the flow, stretched across it). A positioned item
   *  that Fills has its stretched rectangle as width/height already — its
   *  host keeps the margins. Absent = Fixed on both axes. */
  sizing?: DesignSizing;
  /** How many columns it spans in a grid flow container (whole, at least 1;
   *  anything else is one). Ignored outside a grid. */
  span?: number;
}

/** A flow container's layout — the toolkit's row/column box, closed. */
export interface DesignFlow {
  /** Children side by side (`row`), stacked (`column`) or in `columns` equal columns (`grid`). */
  direction: "row" | "column" | "grid";
  /** A grid's column count. */
  columns?: number;
  /** A grid's Row Sizes: whitespace-separated shares ("1 1 2" is three rows, the last twice as tall); absent for rows sized by content. */
  rowSizes?: string;
  /** The space between children, in pixels. */
  gap: number;
  /** The space inside the container's edge, in pixels. */
  padding: number;
  /** Where the children sit along the flow. */
  justify: "start" | "center" | "end" | "between" | "around";
  /** Where the children sit across the flow. */
  align: "start" | "center" | "end" | "stretch" | "baseline";
}

/** How each axis of an item is sized. */
export interface DesignSizing {
  /** The width's mode. */
  width: SizingMode;
  /** The height's mode. */
  height: SizingMode;
}

/** What a press on a design surface does. */
export type DesignTool =
  | {
      /** `pointer`: select and move; `create`: draw a new item;
       *  `interact`: the pointer goes to one item's widget. */
      kind: "pointer";
    }
  | {
      /** `pointer`: select and move; `create`: draw a new item;
       *  `interact`: the pointer goes to one item's widget. */
      kind: "create";
      /** What to create, reported in the `create` change. */
      token: string;
    }
  | {
      /** `pointer`: select and move; `create`: draw a new item;
       *  `interact`: the pointer goes to one item's widget. */
      kind: "interact";
      /** The item whose widget takes the pointer. */
      id: string;
    };

/** Where one item lands when a move carries it out of a flow. */
export interface DesignPosition {
  /** The item. */
  id: string;
  /** Its left, in its new parent's frame. */
  x: number;
  /** Its top, in its new parent's frame. */
  y: number;
}

/** Geometry is in the frame of the item's parent (the surface when it has
 *  none). A `create` or `move` that carries `parent` lands in that container
 *  (`null` = the surface): a create's rect and a move's dx/dy are then in the
 *  NEW parent's frame (new x = old x + dx). Without `parent`, nothing changes
 *  container — the shape a flat surface (Slide) always receives.
 *
 *  Flow containers: a create or move into one carries `index`, the place
 *  among its children (not counting the moving ones) — its x/y mean nothing
 *  there. A move OUT of a flow carries `positions`: where each item lands in
 *  the new frame, because its stored x/y never described where it was laid
 *  out. A resize of a flowed item only means its width/height. */
export type DesignChange =
  | ({
      /** What the gesture proposes: `create` a new item (its rect), `move`
       *  items (by dx/dy), or `resize` one (its new rect). */
      type: "create";
      /** The create tool's token (what to make). */
      token: string;
      /** Drawn by a drag (false: a click, the default size). */
      dragged: boolean;
      /** The container it lands in (null: the surface); absent when it
       *  stays where it is. */
      parent?: string | null;
      /** The container's slot it lands in, when the container has slots. */
      slot?: string;
      /** Its place among a flow container's children. */
      index?: number;
    } & DesignRect)
  | {
      /** What the gesture proposes: `create` a new item (its rect), `move`
       *  items (by dx/dy), or `resize` one (its new rect). */
      type: "move";
      /** The items moved. */
      ids: string[];
      /** How far right they move. */
      dx: number;
      /** How far down they move. */
      dy: number;
      /** The container it lands in (null: the surface); absent when it
       *  stays where it is. */
      parent?: string | null;
      /** The container's slot it lands in, when the container has slots. */
      slot?: string;
      /** Its place among a flow container's children. */
      index?: number;
      /** Where each item lands, when it leaves a flow container. */
      positions?: DesignPosition[];
    }
  | ({
      /** What the gesture proposes: `create` a new item (its rect), `move`
       *  items (by dx/dy), or `resize` one (its new rect). */
      type: "resize";
      /** The item resized. */
      id: string;
      /** The handle dragged: which axes the user sized (e/w width, n/s
       *  height, a corner both). */
      handle: DesignHandle;
    } & DesignRect);

export type DesignHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export interface ResizeOptions {
  min: number | DesignSize;
  bounds: DesignRect;
  /** Nonpositive steps bypass snapping. Snap the moving edge, not the delta. */
  snap: number;
  aspectLocked?: boolean;
}

/** Nearest grid line; nonpositive grid bypasses snap. Half ties go toward +∞.
 *  A snapped zero is +0 (`-0` compares equal and would fail an identity check).
 *  NaN stays NaN so a bad input is not rewritten into a real coordinate. */
export function snap(value: number, grid: number): number {
  if (!(grid > 0)) return value;
  const snapped = snapToCell(value, grid);
  return snapped === 0 ? 0 : snapped;
}

/** Whether a pointer can reach the item on the surface. */
export function onSurface(item: DesignItem): boolean {
  return item.selectable !== false && item.hidden !== true;
}

function editable(item: DesignItem): boolean {
  return onSurface(item) && item.locked !== true;
}

function sizeable(item: DesignItem): boolean {
  return editable(item) && item.resizable !== false;
}

function changed<T extends DesignRect>(item: T, rect: DesignRect): T {
  return item.x === rect.x &&
    item.y === rect.y &&
    item.width === rect.width &&
    item.height === rect.height
    ? item
    : { ...item, ...rect };
}

/** Nearest of eight square handle targets; corners win ties on tiny rects. */
export function hitHandle(
  rect: DesignRect,
  x: number,
  y: number,
  tolerance: number,
): DesignHandle | null {
  const positions: readonly [DesignHandle, number, number][] = [
    ["nw", 0, 0],
    ["ne", 1, 0],
    ["se", 1, 1],
    ["sw", 0, 1],
    ["n", 0.5, 0],
    ["e", 1, 0.5],
    ["s", 0.5, 1],
    ["w", 0, 0.5],
  ];
  let hit: DesignHandle | null = null;
  let distance = Infinity;
  for (const [handle, hx, hy] of positions) {
    const dx = Math.abs(x - rect.x - hx * rect.width);
    const dy = Math.abs(y - rect.y - hy * rect.height);
    if (dx <= tolerance && dy <= tolerance && dx * dx + dy * dy < distance) {
      hit = handle;
      distance = dx * dx + dy * dy;
    }
  }
  return hit;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

/** Opposite edge/corner stays fixed. Side aspect drags center the other axis.
 * Minima beat bounds when both cannot be satisfied; rectangles never flip.
 * Aspect locking is ignored for a zero-size source (no defined aspect ratio).
 * A zero delta is a no-op, even for an off-grid or out-of-bounds source. */
export function applyResize<T extends DesignRect & Partial<DesignItem>>(
  handle: DesignHandle,
  rect: T,
  dx: number,
  dy: number,
  options: ResizeOptions,
): T {
  if (
    rect.locked ||
    rect.selectable === false ||
    rect.hidden ||
    rect.resizable === false ||
    (!dx && !dy)
  )
    return rect;
  const west = handle.includes("w"),
    east = handle.includes("e");
  const north = handle.includes("n"),
    south = handle.includes("s");
  const horizontal = west || east,
    vertical = north || south;
  if ((!horizontal || !dx) && (!vertical || !dy)) return rect;
  const { bounds, snap: grid } = options;
  const minimum =
    typeof options.min === "number" ? { width: options.min, height: options.min } : options.min;
  const minW = Math.max(0, minimum.width, rect.minWidth ?? 0);
  const minH = Math.max(0, minimum.height, rect.minHeight ?? 0);
  const right = rect.x + rect.width,
    bottom = rect.y + rect.height;
  const anchorX = west ? right : east ? rect.x : rect.x + rect.width / 2;
  const anchorY = north ? bottom : south ? rect.y : rect.y + rect.height / 2;
  const maxW = Math.max(
    0,
    west
      ? anchorX - bounds.x
      : east
        ? bounds.x + bounds.width - anchorX
        : 2 * Math.min(anchorX - bounds.x, bounds.x + bounds.width - anchorX),
  );
  const maxH = Math.max(
    0,
    north
      ? anchorY - bounds.y
      : south
        ? bounds.y + bounds.height - anchorY
        : 2 * Math.min(anchorY - bounds.y, bounds.y + bounds.height - anchorY),
  );
  let width = horizontal
    ? west
      ? right - snap(rect.x + dx, grid)
      : snap(right + dx, grid) - rect.x
    : rect.width;
  let height = vertical
    ? north
      ? bottom - snap(rect.y + dy, grid)
      : snap(bottom + dy, grid) - rect.y
    : rect.height;
  if (options.aspectLocked && rect.width > 0 && rect.height > 0) {
    // For corners the larger relative change controls the scale, including shrink.
    const sx = width / rect.width,
      sy = height / rect.height;
    const proposed = !horizontal
      ? sy
      : !vertical
        ? sx
        : Math.abs(sx - 1) >= Math.abs(sy - 1)
          ? sx
          : sy;
    const scale = clamp(
      proposed,
      Math.max(minW / rect.width, minH / rect.height),
      Math.min(maxW / rect.width, maxH / rect.height),
    );
    width = rect.width * scale;
    height = rect.height * scale;
  } else {
    if (horizontal) width = clamp(width, minW, maxW);
    if (vertical) height = clamp(height, minH, maxH);
  }
  return changed(rect, {
    x: west ? right - width : east ? rect.x : anchorX - width / 2,
    y: north ? bottom - height : south ? rect.y : anchorY - height / 2,
    width,
    height,
  });
}

/** Intersecting items in source/z order. Signed marquee extents are accepted;
 * a zero-area marquee selects nothing. Locked items remain selectable; hidden
 * ones are not on the surface to be swept. */
export function marqueeHits<T extends DesignItem>(items: readonly T[], marquee: DesignRect): T[] {
  if (!marquee.width || !marquee.height) return [];
  const left = Math.min(marquee.x, marquee.x + marquee.width);
  const top = Math.min(marquee.y, marquee.y + marquee.height);
  const right = Math.max(marquee.x, marquee.x + marquee.width);
  const bottom = Math.max(marquee.y, marquee.y + marquee.height);
  return items.filter(
    (item) =>
      onSurface(item) &&
      item.x <= right &&
      item.x + item.width >= left &&
      item.y <= bottom &&
      item.y + item.height >= top,
  );
}

function union(items: readonly DesignRect[]): DesignRect {
  const x = Math.min(...items.map((item) => item.x));
  const y = Math.min(...items.map((item) => item.y));
  return {
    x,
    y,
    width: Math.max(...items.map((item) => item.x + item.width)) - x,
    height: Math.max(...items.map((item) => item.y + item.height)) - y,
  };
}

/** One uniform delta every item can take inside its own frame. Items that do
 *  not share a parent cannot be unioned: their x/y belong to unrelated
 *  frames, and one shared bounds freezes or mis-clamps the group. The result
 *  is the intersection of each item's allowable delta. An axis an item is too
 *  large for, or whose ranges do not overlap, freezes for the whole selection. */
export function clampSharedDelta(
  placed: readonly { readonly item: DesignItem; readonly bounds: DesignRect }[],
  dx: number,
  dy: number,
): { dx: number; dy: number } {
  const movable = placed.filter((entry) => editable(entry.item));
  if (!movable.length || (!dx && !dy)) return { dx: 0, dy: 0 };
  let minX = -Infinity;
  let maxX = Infinity;
  let minY = -Infinity;
  let maxY = Infinity;
  let freezeX = false;
  let freezeY = false;
  for (const { item, bounds } of movable) {
    if (item.width > bounds.width) freezeX = true;
    else {
      minX = Math.max(minX, bounds.x - item.x);
      maxX = Math.min(maxX, bounds.x + bounds.width - item.x - item.width);
    }
    if (item.height > bounds.height) freezeY = true;
    else {
      minY = Math.max(minY, bounds.y - item.y);
      maxY = Math.min(maxY, bounds.y + bounds.height - item.y - item.height);
    }
  }
  return {
    dx: freezeX || minX > maxX ? 0 : clamp(dx, minX, maxX),
    dy: freezeY || minY > maxY ? 0 : clamp(dy, minY, maxY),
  };
}

/** One uniform delta clamps the selection union, never individual items.
 * An oversized union cannot fit: freeze that axis, preserving its geometry. */
export function clampMove<T extends DesignItem>(
  items: readonly T[],
  dx: number,
  dy: number,
  bounds: DesignRect,
): T[] {
  const movable = items.filter(editable);
  if (!movable.length || (!dx && !dy)) return [...items];
  const box = union(movable);
  dx =
    box.width > bounds.width
      ? 0
      : clamp(dx, bounds.x - box.x, bounds.x + bounds.width - box.x - box.width);
  dy =
    box.height > bounds.height
      ? 0
      : clamp(dy, bounds.y - box.y, bounds.y + bounds.height - box.y - box.height);
  return items.map((item) =>
    editable(item) ? changed(item, { ...item, x: item.x + dx, y: item.y + dy }) : item,
  );
}

export interface NudgeOptions extends ResizeOptions {
  /** Ctrl uses 1px instead of the grid step. Shift resizes from the SE corner. */
  ctrl?: boolean;
  shift?: boolean;
}

/** dx/dy are direction units (usually -1, 0, 1), not pixel distances. */
export function nudge<T extends DesignItem>(
  items: readonly T[],
  dx: number,
  dy: number,
  options: NudgeOptions,
): T[] {
  const step = options.ctrl ? 1 : options.snap > 0 ? options.snap : 1;
  return options.shift
    ? items.map((item) => applyResize("se", item, dx * step, dy * step, { ...options, snap: 0 }))
    : clampMove(items, dx * step, dy * step, options.bounds);
}

// Format commands do not clamp to a surface: doing so would break alignment
// or spacing. The first eligible selection item is the reference for alignment
// and same-size; locked/unselectable entries cannot become that reference.
function align<T extends DesignItem>(items: readonly T[], axis: "x" | "y", fraction: number): T[] {
  const anchor = items.find(editable);
  if (!anchor) return [...items];
  const size = axis === "x" ? "width" : "height";
  const position = anchor[axis] + anchor[size] * fraction;
  return items.map((item) =>
    editable(item) ? changed(item, { ...item, [axis]: position - item[size] * fraction }) : item,
  );
}

export const alignLeft = <T extends DesignItem>(items: readonly T[]): T[] => align(items, "x", 0);
export const alignRight = <T extends DesignItem>(items: readonly T[]): T[] => align(items, "x", 1);
export const alignTop = <T extends DesignItem>(items: readonly T[]): T[] => align(items, "y", 0);
export const alignBottom = <T extends DesignItem>(items: readonly T[]): T[] => align(items, "y", 1);
export const alignCenterH = <T extends DesignItem>(items: readonly T[]): T[] =>
  align(items, "x", 0.5);
export const alignCenterV = <T extends DesignItem>(items: readonly T[]): T[] =>
  align(items, "y", 0.5);

export function alignToGrid<T extends DesignItem>(items: readonly T[], grid: number): T[] {
  return items.map((item) =>
    editable(item)
      ? changed(item, { ...item, x: snap(item.x, grid), y: snap(item.y, grid) })
      : item,
  );
}

function sized<T extends DesignItem>(item: T, width?: number, height?: number): T {
  return changed(item, {
    ...item,
    width: width === undefined ? item.width : Math.max(0, item.minWidth ?? 0, width),
    height: height === undefined ? item.height : Math.max(0, item.minHeight ?? 0, height),
  });
}

function sameSize<T extends DesignItem>(items: readonly T[], width: boolean, height: boolean): T[] {
  const anchor = items.find(sizeable);
  if (!anchor) return [...items];
  return items.map((item) =>
    sizeable(item)
      ? sized(item, width ? anchor.width : undefined, height ? anchor.height : undefined)
      : item,
  );
}

export const sameWidth = <T extends DesignItem>(items: readonly T[]): T[] =>
  sameSize(items, true, false);
export const sameHeight = <T extends DesignItem>(items: readonly T[]): T[] =>
  sameSize(items, false, true);
export const sameBoth = <T extends DesignItem>(items: readonly T[]): T[] =>
  sameSize(items, true, true);

/** Nearest grid dimensions, then per-item minima (which take precedence). */
export function sizeToGrid<T extends DesignItem>(items: readonly T[], grid: number): T[] {
  return items.map((item) =>
    sizeable(item) ? sized(item, snap(item.width, grid), snap(item.height, grid)) : item,
  );
}

function spacing<T extends DesignItem>(
  items: readonly T[],
  axis: "x" | "y",
  mode: "equal" | "increase" | "decrease" | "remove",
  amount = 0,
): T[] {
  const ordered = items.filter(editable).sort((a, b) => a[axis] - b[axis]);
  if (ordered.length < (mode === "equal" ? 3 : 2)) return [...items];
  const size = axis === "x" ? "width" : "height";
  const first = requiredItem(ordered, 0);
  const last = requiredItem(ordered, ordered.length - 1);
  const gap =
    (last[axis] + last[size] - first[axis] - ordered.reduce((sum, item) => sum + item[size], 0)) /
    (ordered.length - 1);
  const updates = new Map<T, T>();
  let end = first[axis] + first[size];
  for (let i = 1; i < ordered.length; i++) {
    const item = requiredItem(ordered, i);
    const previous = requiredItem(ordered, i - 1);
    const oldGap = item[axis] - previous[axis] - previous[size];
    const nextGap =
      mode === "equal"
        ? gap
        : mode === "remove"
          ? 0
          : mode === "increase"
            ? oldGap + Math.max(0, amount)
            : Math.max(0, oldGap - Math.max(0, amount));
    // Keep both extremes exact for equal spacing, avoiding floating-point drift.
    const position = mode === "equal" && i === ordered.length - 1 ? item[axis] : end + nextGap;
    updates.set(item, changed(item, { ...item, [axis]: position }));
    end = position + item[size];
  }
  return items.map((item) => updates.get(item) ?? item);
}

/** Equal edge-to-edge gaps; first and last stay fixed. Overlap may be negative. */
export const distributeH = <T extends DesignItem>(items: readonly T[]): T[] =>
  spacing(items, "x", "equal");
export const distributeV = <T extends DesignItem>(items: readonly T[]): T[] =>
  spacing(items, "y", "equal");
/** Preserve the first item; adjust each existing gap by amount. Decrease stops at zero. */
export const increaseSpacingH = <T extends DesignItem>(items: readonly T[], amount: number): T[] =>
  spacing(items, "x", "increase", amount);
export const increaseSpacingV = <T extends DesignItem>(items: readonly T[], amount: number): T[] =>
  spacing(items, "y", "increase", amount);
export const decreaseSpacingH = <T extends DesignItem>(items: readonly T[], amount: number): T[] =>
  spacing(items, "x", "decrease", amount);
export const decreaseSpacingV = <T extends DesignItem>(items: readonly T[], amount: number): T[] =>
  spacing(items, "y", "decrease", amount);
export const removeSpacingH = <T extends DesignItem>(items: readonly T[]): T[] =>
  spacing(items, "x", "remove");
export const removeSpacingV = <T extends DesignItem>(items: readonly T[]): T[] =>
  spacing(items, "y", "remove");

/** Center the selection as a rigid group, on either or both axes. */
export function centerInSurface<T extends DesignItem>(
  items: readonly T[],
  surface: DesignRect,
  axis: "horizontal" | "vertical" | "both" = "both",
): T[] {
  const movable = items.filter(editable);
  if (!movable.length) return [...items];
  const box = union(movable);
  const dx = axis === "vertical" ? 0 : surface.x + (surface.width - box.width) / 2 - box.x;
  const dy = axis === "horizontal" ? 0 : surface.y + (surface.height - box.height) / 2 - box.y;
  return items.map((item) =>
    editable(item) ? changed(item, { ...item, x: item.x + dx, y: item.y + dy }) : item,
  );
}

// ── Nesting ──────────────────────────────────────────────────────────────
// Items name their container with `parent`; their x/y are in its frame. The
// helpers below resolve that tree once per call: an unknown, self or cyclic
// parent is the surface, so every item has exactly one place.

/** Each item's effective parent id (null = the surface). */
export function parentsOf(items: readonly DesignItem[]): Map<string, string | null> {
  const ids = new Set(items.map((item) => item.id));
  const parent = new Map<string, string | null>();
  for (const item of items) {
    const up = item.parent;
    parent.set(item.id, up !== undefined && up !== item.id && ids.has(up) ? up : null);
  }
  for (const item of items) {
    const seen = new Set<string>([item.id]);
    let cursor = parent.get(item.id) ?? null;
    while (cursor !== null) {
      if (seen.has(cursor)) {
        parent.set(item.id, null);
        break;
      }
      seen.add(cursor);
      cursor = parent.get(cursor) ?? null;
    }
  }
  return parent;
}

/** Whether `id` is `ancestor` or sits (at any depth) inside it. */
export function isWithin(
  parents: ReadonlyMap<string, string | null>,
  id: string,
  ancestor: string,
): boolean {
  for (let cursor: string | null = id; cursor !== null; cursor = parents.get(cursor) ?? null)
    if (cursor === ancestor) return true;
  return false;
}

/** The item's rectangle in surface coordinates. `rectOf` supplies each
 *  item's own (parent-relative) rect — a gesture's preview, say. */
export function absoluteRect<T extends DesignItem>(
  items: readonly T[],
  id: string,
  rectOf: (item: T) => DesignRect = (item) => item,
  parents: ReadonlyMap<string, string | null> = parentsOf(items),
): DesignRect | null {
  const byId = new Map(items.map((item) => [item.id, item]));
  const item = byId.get(id);
  if (!item) return null;
  const own = rectOf(item);
  let x = own.x,
    y = own.y;
  for (let up = parents.get(id) ?? null; up !== null; up = parents.get(up) ?? null) {
    const rect = rectOf(
      requiredValue(byId.get(up), "design-surface-geom.ts: expected byId.get(up)"),
    );
    x += rect.x;
    y += rect.y;
  }
  return { x, y, width: own.width, height: own.height };
}

function inside(rect: DesignRect, x: number, y: number): boolean {
  return x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height;
}

/** The innermost, topmost item under the surface point that `accept` takes.
 *  Children are above their container and clipped to it, so a point outside
 *  a container never reaches its children; a hidden item hides its subtree.
 *  `enter` decides whether a container's children are searched at all. */
export function hitItem<T extends DesignItem>(
  items: readonly T[],
  x: number,
  y: number,
  accept: (item: T) => boolean = onSurface,
  enter: (item: T) => boolean = () => true,
): T | undefined {
  const parents = parentsOf(items);
  const search = (container: string | null, ox: number, oy: number): T | undefined => {
    const level = items.filter((item) => parents.get(item.id) === container);
    for (let i = level.length - 1; i >= 0; i--) {
      const item = requiredItem(level, i);
      if (item.hidden) continue;
      const rect = { x: ox + item.x, y: oy + item.y, width: item.width, height: item.height };
      if (!inside(rect, x, y)) continue;
      const inner = enter(item) ? search(item.id, rect.x, rect.y) : undefined;
      if (inner) return inner;
      if (accept(item)) return item;
    }
    return undefined;
  };
  return search(null, 0, 0);
}

/** The container an item dropped (or drawn) at the surface point lands in:
 *  the innermost visible container under it that is neither moving nor
 *  inside something that is. Null is the surface. */
export function dropTarget<T extends DesignItem>(
  items: readonly T[],
  x: number,
  y: number,
  moving: ReadonlySet<string> = new Set(),
): T | null {
  const parents = parentsOf(items);
  const moved = (item: T) => [...moving].some((id) => isWithin(parents, item.id, id));
  return (
    hitItem(
      items,
      x,
      y,
      (item) => item.container === true && !moved(item),
      (item) => !moved(item),
    ) ?? null
  );
}

/** Where a drop at `point` (in the flow container's frame) lands among its
 *  children, laid out at `rects` in flow order: the number of children whose
 *  middle along the flow lies before the point. */
export function flowIndex(
  rects: readonly DesignRect[],
  direction: DesignFlow["direction"],
  point: { x: number; y: number },
): number {
  const at = direction === "row" ? point.x : point.y;
  return rects.filter((r) =>
    direction === "row" ? r.x + r.width / 2 < at : r.y + r.height / 2 < at,
  ).length;
}

/** The insertion line for `index`: halfway into the gap before that child
 *  (or after the last), across the container's content, in its frame. */
export function flowInsertion(
  rects: readonly DesignRect[],
  flow: DesignFlow,
  container: DesignSize,
  index: number,
): DesignRect {
  const row = flow.direction === "row";
  const before = itemAt(rects, index - 1);
  const after = itemAt(rects, index);
  const main = after
    ? (row ? after.x : after.y) - (before ? flow.gap / 2 : Math.min(flow.gap, flow.padding) / 2)
    : before
      ? (row ? before.x + before.width : before.y + before.height) + flow.gap / 2
      : flow.padding;
  const cross0 = flow.padding;
  const crossSize = Math.max(0, (row ? container.height : container.width) - flow.padding * 2);
  return row
    ? { x: main - 1, y: cross0, width: 2, height: crossSize }
    : { x: cross0, y: main - 1, width: crossSize, height: 2 };
}
import { requiredItem } from "../std/array.ts";
