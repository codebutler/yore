import { requiredValue as checkedInvariant } from "../required-value.ts";
/**
 * Output damage: which part of the desktop output a frame has to repaint and
 * present, the way a wlroots compositor tracks it. Each root (window, popover,
 * wallpaper, ...) reports a presentation record; `diffRoots` turns two frames'
 * records into screen damage, and `unionDamage` / `toDevice` shape that into
 * the few device-pixel rectangles a host presents.
 *
 * Pure and headless: this module imports only `./geometry-contract.ts`. Nothing here knows
 * a window, an app or a host. When a change's bounds are unknown the answer is
 * `FULL_DAMAGE`, so a frame never presents pixels that differ from a full
 * recomposite of the same state.
 *
 * A root's `bounds` must include everything it paints (shadow and gutter
 * overhang too); zero-area bounds mean it paints nothing. Unknown extents are
 * `null`, and non-finite numbers (NaN, +-Infinity) in bounds or rects count as
 * unknown: they give full damage, never a silently dropped rect.
 *
 * `diffRoots` works in desktop CSS px and does not cap its result. Convert
 * each rect with `toDevice` and cap with `unionDamage` in one unit (device px,
 * against the surface size), after the diff.
 *
 * Unlike wlroots there is no damage ring: every host's output is one surface
 * the compositor owns and keeps, so a buffer's age is 1, or 0 right after the
 * surface is created (`regionFor`).
 */
import type { Rect } from "./geometry-contract.ts";

/** At most this many rectangles survive a union; past it the cheapest pair merges. */
export const OUTPUT_DAMAGE_MAX_RECTS = 8;
/** A union covering more than this fraction of the output becomes full damage. */
export const OUTPUT_DAMAGE_FULL_FRACTION = 0.5;
/** Device pixels added around a damaged rectangle, after rounding outward. */
export const OUTPUT_DAMAGE_AA_OUTSET = 1;
/** CSS px a window's raster extends past its frame on every side, for its
 *  drop shadow; window-effect snapshots use the same margin. A window's
 *  presented bounds are its frame rect outset by this. */
export const WINDOW_PICTURE_GUTTER = 16;

/** What changed on the output: all of it, or a list of rectangles (empty: nothing). */
export type OutputDamage =
  | { readonly kind: "full" }
  | { readonly kind: "rects"; readonly rects: readonly Rect[] };

export const FULL_DAMAGE: OutputDamage = Object.freeze({ kind: "full" });
export const NO_DAMAGE: OutputDamage = Object.freeze({
  kind: "rects",
  rects: Object.freeze([]) as readonly Rect[],
});

/** The stable stacking key: [z, mountOrder], compared lexicographically. */
export type StackKey = readonly [z: number, mountOrder: number];

/**
 * What one root presents this frame. Rects are in desktop CSS px;
 * `bounds: null` means the root has no known extent.
 */
export interface RootPresentation {
  readonly id: number;
  readonly bounds: Rect | null;
  readonly opacity: number;
  readonly stack: StackKey;
  readonly visible: boolean;
  /** What changed inside the root since the previous frame. */
  readonly content: OutputDamage;
  /** Where every pixel the root presents is fully opaque, desktop CSS px
   *  (wlroots' `set_opaque_region`): roots below it need not be drawn
   *  there. Already snapped inward to whole device pixels (`toDeviceInner`,
   *  which also insets one antialiasing pixel). The compositor insets it one
   *  pixel more when it maps the region to device pixels to cut what it
   *  draws (`occlusion()`), on purpose: a root below is drawn one extra pixel
   *  around the opaque root above, which paints over it, so the double inset
   *  only ever draws more, never less. `occludeContent` uses the region as
   *  given. `null` when that cannot be proven: when in doubt, not opaque. */
  readonly opaque: Rect | null;
}

function makeRect(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function isFiniteRect(r: Rect): boolean {
  return (
    Number.isFinite(r.left) &&
    Number.isFinite(r.top) &&
    Number.isFinite(r.right) &&
    Number.isFinite(r.bottom)
  );
}

function rectIsEmpty(r: Rect): boolean {
  return !(r.right > r.left && r.bottom > r.top);
}

function rectArea(r: Rect): number {
  return rectIsEmpty(r) ? 0 : (r.right - r.left) * (r.bottom - r.top);
}

function boundingBox(a: Rect, b: Rect): Rect {
  return makeRect(
    Math.min(a.left, b.left),
    Math.min(a.top, b.top),
    Math.max(a.right, b.right),
    Math.max(a.bottom, b.bottom),
  );
}

function intersection(a: Rect, b: Rect): Rect | null {
  const r = makeRect(
    Math.max(a.left, b.left),
    Math.max(a.top, b.top),
    Math.min(a.right, b.right),
    Math.min(a.bottom, b.bottom),
  );
  return rectIsEmpty(r) ? null : r;
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === null || b === null) return a === b;
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

function rects(list: readonly Rect[]): OutputDamage {
  const kept: Rect[] = [];
  for (const r of list) {
    if (!rectIsEmpty(r) && !kept.some((k) => sameRect(k, r))) kept.push(r);
  }
  return kept.length === 0 ? NO_DAMAGE : { kind: "rects", rects: kept };
}

/** True when nothing changed. Full damage is never empty. */
export function isEmpty(d: OutputDamage): boolean {
  return d.kind === "rects" && d.rects.every(rectIsEmpty);
}

/** The bounding box of the damage; null for full damage or none. */
export function bounds(d: OutputDamage): Rect | null {
  if (d.kind === "full") return null;
  let box: Rect | null = null;
  for (const r of d.rects) {
    if (rectIsEmpty(r)) continue;
    box = box === null ? r : boundingBox(box, r);
  }
  return box;
}

/** A damage whose bounding box covers at most this many times the rects'
 *  summed area composes its bounding box, under one rectangle clip. */
export const OUTPUT_DAMAGE_BOX_SLACK = 1.5;

/**
 * The region a compositor clips to for `d`, as cheap clips: the bounding box
 * when it is at most `OUTPUT_DAMAGE_BOX_SLACK` times the rects' area (one
 * rectangle; the extra pixels are recomposed, and reported as damage), else
 * the rects themselves, each composed under its own rectangle clip. A
 * multi-rectangle clip path is never needed: a GPU rasterizes one as a
 * stencil mask, which costs more than recomposing a little extra.
 */
export function clipRegion(d: OutputDamage): OutputDamage {
  if (d.kind === "full" || d.rects.length < 2) return d;
  const box = bounds(d);
  if (box === null) return d;
  let area = 0;
  for (const r of d.rects) if (!rectIsEmpty(r)) area += r.width * r.height;
  return box.width * box.height <= area * OUTPUT_DAMAGE_BOX_SLACK
    ? { kind: "rects", rects: [box] }
    : d;
}

/**
 * Maps a CSS-px rect to device pixels: scaled, rounded outward, outset by
 * `OUTPUT_DAMAGE_AA_OUTSET` and clamped to the surface's real size. Null when
 * nothing of it lies on the surface. A non-finite rect or scale is unknown, so
 * it gives the whole surface.
 */
export function toDevice(
  rect: Rect,
  scale: number,
  surface: { width: number; height: number },
): Rect | null {
  const whole = makeRect(0, 0, surface.width, surface.height);
  // An unknown extent damages the whole surface rather than vanishing.
  if (!isFiniteRect(rect) || !Number.isFinite(scale)) return rectIsEmpty(whole) ? null : whole;
  const out = OUTPUT_DAMAGE_AA_OUTSET;
  const left = Math.max(0, Math.floor(rect.left * scale) - out);
  const top = Math.max(0, Math.floor(rect.top * scale) - out);
  const right = Math.min(surface.width, Math.ceil(rect.right * scale) + out);
  const bottom = Math.min(surface.height, Math.ceil(rect.bottom * scale) + out);
  const device = makeRect(left, top, right, bottom);
  return rectIsEmpty(device) ? null : device;
}

/**
 * The device pixels a CSS-px rect wholly covers: scaled, rounded inward, inset
 * by `OUTPUT_DAMAGE_AA_OUTSET` (an antialiased or resampled edge never counts)
 * and clamped to the surface. Null when no whole pixel is covered or the rect
 * or scale is unknown. The opposite of `toDevice`: an opaque region must never
 * claim a pixel it only partly covers.
 */
export function toDeviceInner(
  rect: Rect,
  scale: number,
  surface: { width: number; height: number },
): Rect | null {
  if (!isFiniteRect(rect) || !Number.isFinite(scale) || scale <= 0) return null;
  const inset = OUTPUT_DAMAGE_AA_OUTSET;
  // A rect already on the device grid (a snapped opaque region) maps back to
  // exactly its pixels, whatever the float error of `n / scale * scale`.
  const near = (v: number) => (Math.abs(v - Math.round(v)) < 1e-6 ? Math.round(v) : v);
  const left = Math.max(0, Math.ceil(near(rect.left * scale)) + inset);
  const top = Math.max(0, Math.ceil(near(rect.top * scale)) + inset);
  const right = Math.min(surface.width, Math.floor(near(rect.right * scale)) - inset);
  const bottom = Math.min(surface.height, Math.floor(near(rect.bottom * scale)) - inset);
  const device = makeRect(left, top, right, bottom);
  return rectIsEmpty(device) ? null : device;
}

/**
 * Merges overlapping rects into their bounding boxes until none overlap. A
 * merge can grow a box over rects already passed, so passes repeat until one
 * merges nothing: O(n^2) per pass, at most n passes (O(n^3) worst case, one or
 * two passes in practice). n is a frame's handful of roots.
 */
function mergeOverlaps(input: Rect[]): Rect[] {
  const list = input.slice();
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; ) {
        if (
          intersection(
            checkedInvariant(list[i], "required list[i]"),
            checkedInvariant(list[j], "required list[j]"),
          ) === null
        ) {
          j++;
          continue;
        }
        list[i] = boundingBox(
          checkedInvariant(list[i], "required list[i]"),
          checkedInvariant(list[j], "required list[j]"),
        );
        list.splice(j, 1);
        merged = true;
      }
    }
  }
  return list;
}

/**
 * Combines two damages. Overlapping rects merge; past
 * `OUTPUT_DAMAGE_MAX_RECTS` the pair whose bounding box adds the least area
 * merges, repeatedly; a result covering more than `OUTPUT_DAMAGE_FULL_FRACTION`
 * of `area` is full damage.
 */
export function unionDamage(
  a: OutputDamage,
  b: OutputDamage,
  area: { width: number; height: number },
): OutputDamage {
  if (a.kind === "full" || b.kind === "full") return FULL_DAMAGE;
  if (!a.rects.every(isFiniteRect) || !b.rects.every(isFiniteRect)) return FULL_DAMAGE;
  const list = capRects(mergeOverlaps([...a.rects, ...b.rects].filter((r) => !rectIsEmpty(r))));
  let covered = 0;
  for (const r of list) covered += rectArea(r);
  if (covered > OUTPUT_DAMAGE_FULL_FRACTION * area.width * area.height && covered > 0) {
    return FULL_DAMAGE;
  }
  return rects(list);
}

/** Disjoint rects capped at `OUTPUT_DAMAGE_MAX_RECTS`: the pair whose
 *  bounding box adds the least area merges, repeatedly. The result covers
 *  everything the input did (and may cover more), and stays disjoint. */
function capRects(input: Rect[]): Rect[] {
  let list = input;
  while (list.length > OUTPUT_DAMAGE_MAX_RECTS) {
    let bestI = 0;
    let bestJ = 1;
    let bestCost = Infinity;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const cost =
          rectArea(
            boundingBox(
              checkedInvariant(list[i], "required list[i]"),
              checkedInvariant(list[j], "required list[j]"),
            ),
          ) -
          rectArea(checkedInvariant(list[i], "required list[i]")) -
          rectArea(checkedInvariant(list[j], "required list[j]"));
        if (cost < bestCost) {
          bestCost = cost;
          bestI = i;
          bestJ = j;
        }
      }
    }
    list[bestI] = boundingBox(
      checkedInvariant(list[bestI], "required list[bestI]"),
      checkedInvariant(list[bestJ], "required list[bestJ]"),
    );
    list.splice(bestJ, 1);
    list = mergeOverlaps(list);
  }
  return list;
}

/** `r` less `hole`: up to four disjoint pieces (bands above and below, then
 *  the left and right of the middle). */
function subtractRect(r: Rect, hole: Rect): Rect[] {
  const cut = intersection(r, hole);
  if (cut === null) return [r];
  const pieces = [
    makeRect(r.left, r.top, r.right, cut.top),
    makeRect(r.left, cut.bottom, r.right, r.bottom),
    makeRect(r.left, cut.top, cut.left, cut.bottom),
    makeRect(cut.right, cut.top, r.right, cut.bottom),
  ];
  return pieces.filter((piece) => !rectIsEmpty(piece));
}

/**
 * `region` less the `opaque` rects: what of it still shows through the opaque
 * roots above (wlroots' per-node visible region). At most
 * `OUTPUT_DAMAGE_MAX_RECTS` disjoint rects; past that, pieces merge into
 * bounding boxes, which only ever adds area (a merged box may reach under an
 * opaque rect, where drawing is harmless). Full damage, having no rects, is
 * returned as it is; a non-finite opaque rect covers nothing.
 */
export function subtractOpaque(region: OutputDamage, opaque: readonly Rect[]): OutputDamage {
  if (region.kind === "full") return region;
  const holes = opaque.filter((hole) => isFiniteRect(hole) && !rectIsEmpty(hole));
  if (holes.length === 0) return region;
  let pieces = region.rects.filter((r) => !rectIsEmpty(r));
  for (const hole of holes) {
    if (pieces.length === 0) break;
    pieces = pieces.flatMap((piece) => subtractRect(piece, hole));
  }
  // The input's rects may overlap one another; the pieces of one never do.
  return rects(capRects(mergeOverlaps(pieces)));
}

/**
 * The region to repaint given the buffer's age: 1 means the surface holds the
 * previous frame, so only `current`; anything else (0: just created) is full.
 */
export function regionFor(current: OutputDamage, bufferAge: number): OutputDamage {
  return bufferAge === 1 ? current : FULL_DAMAGE;
}

function stackBefore(a: StackKey, b: StackKey): boolean {
  return a[0] !== b[0] ? a[0] < b[0] : a[1] < b[1];
}

/**
 * Each root's `content` less the opaque regions of the shown roots above it
 * (wlroots clips a surface's damage to its visible region): a change wholly
 * under an opaque window shows nowhere, so it damages nothing. Full content
 * with known bounds becomes those bounds first. Bounds, opacity, stacking and
 * visibility are untouched, so a root that moves, appears or is uncovered
 * still damages its whole extent through `diffRoots`. A root's `opaque` must
 * be on the device grid (`toDeviceInner`), so what it removes is whole pixels
 * the root above paints opaque.
 */
export function occludeContent(roots: readonly RootPresentation[]): RootPresentation[] {
  const out = roots.slice();
  const order = roots
    .map((_, i) => i)
    .sort((a, b) => {
      const sa = checkedInvariant(roots[a], "required roots[a]").stack,
        sb = checkedInvariant(roots[b], "required roots[b]").stack;
      return stackBefore(sa, sb) ? -1 : stackBefore(sb, sa) ? 1 : 0;
    });
  const above: Rect[] = [];
  for (let k = order.length - 1; k >= 0; k--) {
    const i = checkedInvariant(order[k], "required order[k]");
    const root = checkedInvariant(roots[i], "Output damage root");
    if (!root.visible) continue;
    if (above.length > 0) {
      let content = root.content;
      if (content.kind === "full" && root.bounds !== null && isFiniteRect(root.bounds))
        content = rects([root.bounds]);
      if (content.kind === "rects" && content.rects.every(isFiniteRect)) {
        const visible = subtractOpaque(content, above);
        if (visible !== root.content) out[i] = { ...root, content: visible };
      }
    }
    const opaque = root.opaque ?? null;
    if (opaque !== null && isFiniteRect(opaque) && !rectIsEmpty(opaque)) above.push(opaque);
  }
  return out;
}

/** Non-finite bounds are unknown (null). */
function normalizeRoot(root: RootPresentation): RootPresentation {
  return root.bounds !== null && !isFiniteRect(root.bounds) ? { ...root, bounds: null } : root;
}

/**
 * Screen damage (CSS px) between two frames' root records. The result is not
 * capped; pass it through `unionDamage` with the output size.
 *
 * - a root added, removed, shown or hidden damages its bounds;
 * - a change in bounds or opacity damages old and new bounds (a root whose
 *   picture is reused but whose cut moves, like a rolling-up window, is this
 *   case: it covers the band the edge sweeps);
 * - two roots with overlapping bounds whose relative stack order flipped
 *   damage their intersection;
 * - otherwise the root's `content`, clipped to its bounds;
 * - anything of that kind involving unknown (null) bounds is full damage.
 */
export function diffRoots(
  previous: readonly RootPresentation[],
  next: readonly RootPresentation[],
): OutputDamage {
  previous = previous.map(normalizeRoot);
  next = next.map(normalizeRoot);
  const before = new Map<number, RootPresentation>();
  for (const root of previous) before.set(root.id, root);
  const after = new Map<number, RootPresentation>();
  for (const root of next) after.set(root.id, root);

  const out: Rect[] = [];
  /** Damages a root's extent; false when it has none to damage. */
  const damageBounds = (root: RootPresentation): boolean => {
    if (root.bounds === null) return false;
    out.push(root.bounds);
    return true;
  };

  const both: { prev: RootPresentation; cur: RootPresentation }[] = [];

  for (const prev of previous) {
    const cur = after.get(prev.id);
    if (cur === undefined) {
      // Removed: only a root that was showing leaves anything behind.
      if (prev.visible && !damageBounds(prev)) return FULL_DAMAGE;
      continue;
    }
    both.push({ prev, cur });
  }
  for (const cur of next) {
    if (before.has(cur.id)) continue;
    if (cur.visible && !damageBounds(cur)) return FULL_DAMAGE;
  }

  for (const { prev, cur } of both) {
    if (!prev.visible && !cur.visible) continue;
    if (prev.visible !== cur.visible) {
      // Shown or hidden: the bounds of the side that is showing.
      const showing = cur.visible ? cur : prev;
      if (!damageBounds(showing)) return FULL_DAMAGE;
      continue;
    }
    if (!sameRect(prev.bounds, cur.bounds) || prev.opacity !== cur.opacity) {
      if (prev.bounds === null || cur.bounds === null) return FULL_DAMAGE;
      out.push(prev.bounds, cur.bounds);
      continue;
    }
    if (cur.content.kind === "full") {
      if (!damageBounds(cur)) return FULL_DAMAGE;
    } else {
      // A non-finite content rect is unknown damage, whatever the bounds.
      if (!cur.content.rects.every(isFiniteRect)) return FULL_DAMAGE;
      for (const r of cur.content.rects) {
        const clipped = cur.bounds === null ? r : intersection(r, cur.bounds);
        if (clipped !== null) out.push(clipped);
      }
    }
  }

  // A pair of roots drawn in both frames whose stacking order swapped.
  for (let i = 0; i < both.length; i++) {
    const a = checkedInvariant(both[i], "required both[i]");
    if (!a.prev.visible || !a.cur.visible) continue;
    for (let j = i + 1; j < both.length; j++) {
      const b = checkedInvariant(both[j], "required both[j]");
      if (!b.prev.visible || !b.cur.visible) continue;
      const flipped =
        stackBefore(a.prev.stack, b.prev.stack) !== stackBefore(a.cur.stack, b.cur.stack);
      if (!flipped) continue;
      // Either frame's bounds may be where they overlap; use both.
      for (const [pa, pb] of [
        [a.prev, b.prev],
        [a.cur, b.cur],
      ] as const) {
        if (pa.bounds === null || pb.bounds === null) return FULL_DAMAGE;
        const overlap = intersection(pa.bounds, pb.bounds);
        if (overlap !== null) out.push(overlap);
      }
    }
  }

  return rects(out);
}
