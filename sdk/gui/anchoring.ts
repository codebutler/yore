// Anchoring — how a positioned widget keeps its place as its frame (the box
// it is positioned in) changes size, as a closed value.
//
// A placement says where the widget is (`x`, `y`, `width`, `height`) when its
// frame is `frameWidth` × `frameHeight`, and which edge of the frame it keeps
// its distance to on each axis: "start" (left / top), "end" (right / bottom)
// or "center" (its offset from the frame's middle, which moves by half of
// what the frame grows). An axis whose sizing is Fill keeps BOTH distances —
// it stretches — and its Fill min/max clamp the stretch (sizing.ts).
//
// The kernel lowers a placement into offsets both renderers lay out in the
// layout pass: a pixel `left`/`right` (or `top`/`bottom`), and for "center"
// the closed `centerLeft`/`centerTop` offset from the frame's middle, which
// each renderer puts on a whole pixel. Nothing re-places the widget after a
// resize; the frame's size is the only input that changes.
//
// Pure and DOM-free; bun-tested (anchoring.test.ts, with real Yoga geometry).

import type { Insets, LayoutState, Length } from "../platform/renderer/types.ts";

/** Which edge of its frame a positioned widget keeps its distance to on one axis: "start" (left or top), "end" (right or bottom) or "center" (its place relative to the frame's middle). */
export type AxisAnchor = "start" | "center" | "end";

/** Where a positioned widget is in its frame, and which edges it follows when the frame changes size. */
export interface AnchoredPlacement {
  /** The left edge, in pixels from the frame's left edge, when the frame is `frameWidth` wide. */
  readonly x: number;
  /** The top edge, in pixels from the frame's top edge, when the frame is `frameHeight` tall. */
  readonly y: number;
  /** The width at that frame size (what a Fill width stretches from). */
  readonly width: number;
  /** The height at that frame size (what a Fill height stretches from). */
  readonly height: number;
  /** The frame's outer width the placement was given against, in pixels. */
  readonly frameWidth: number;
  /** The frame's outer height the placement was given against, in pixels. */
  readonly frameHeight: number;
  /** The edge followed across: "start" (left), "end" (right) or "center". A Fill width follows both. */
  readonly horizontal: AxisAnchor;
  /** The edge followed down: "start" (top), "end" (bottom) or "center". A Fill height follows both. */
  readonly vertical: AxisAnchor;
}

/** One axis of a placement, in its own terms. */
export interface AnchoredAxis {
  readonly start: number;
  readonly size: number;
  readonly frame: number;
  readonly anchor: AxisAnchor;
}

export type AnchorAxis = "x" | "y";

/** One axis of `placement`. */
export function placementAxis(placement: AnchoredPlacement, axis: AnchorAxis): AnchoredAxis {
  return axis === "x"
    ? {
        start: placement.x,
        size: placement.width,
        frame: placement.frameWidth,
        anchor: placement.horizontal,
      }
    : {
        start: placement.y,
        size: placement.height,
        frame: placement.frameHeight,
        anchor: placement.vertical,
      };
}

/** `placement` with one axis replaced. */
export function withPlacementAxis(
  placement: AnchoredPlacement,
  axis: AnchorAxis,
  value: AnchoredAxis,
): AnchoredPlacement {
  return axis === "x"
    ? {
        ...placement,
        x: value.start,
        width: value.size,
        frameWidth: value.frame,
        horizontal: value.anchor,
      }
    : {
        ...placement,
        y: value.start,
        height: value.size,
        frameHeight: value.frame,
        vertical: value.anchor,
      };
}

/** How one axis is laid out: stretched between both edges (a Fill axis),
 *  or at its own size. `min`/`max` are a Fill axis's bounds. */
export interface AxisFit {
  readonly fill: boolean;
  readonly min?: number;
  readonly max?: number;
}

/** Where one axis is when its frame is `now` long: the start and the size.
 *  `size` is the widget's own size now on an axis that is not stretched
 *  (a Hug axis's content may differ from the placement's); a stretched
 *  axis's size is derived, then clamped. The same rule the layout realizes. */
export function projectAxis(
  value: AnchoredAxis,
  fit: AxisFit,
  now: number,
  size: number = value.size,
): { start: number; size: number } {
  const grown = now - value.frame;
  if (fit.fill) {
    let stretched = value.size + grown;
    if (fit.max !== undefined) stretched = Math.min(fit.max, stretched);
    if (fit.min !== undefined) stretched = Math.max(fit.min, stretched);
    return { start: value.start, size: Math.max(0, stretched) };
  }
  switch (value.anchor) {
    case "start":
      return { start: value.start, size };
    case "end":
      // The far edge keeps its distance: right = frame - start - size.
      return { start: now - (value.frame - value.start - value.size) - size, size };
    case "center":
      // On a whole pixel, as the layout places it (half-way rounds up).
      return { start: Math.round(value.start + grown / 2), size };
  }
}

/** The same placement given again against a frame `now` long, with a new
 *  start and/or size on one axis (code moved or resized the widget): its
 *  distances to the edges it follows are the ones it has from there. */
export function rebaseAxis(
  value: AnchoredAxis,
  now: number,
  current: { readonly start: number; readonly size: number },
  changes: { readonly start?: number; readonly size?: number },
): AnchoredAxis {
  return {
    anchor: value.anchor,
    frame: now,
    start: changes.start ?? current.start,
    size: changes.size ?? current.size,
  };
}

const px = (value: number): Length => ({ unit: "px", value });
const AUTO: Length = { unit: "auto" };

/** The frame's padding box along one axis: the offsets resolve against it,
 *  which is the frame's outer size less its borders. */
function inner(frame: number, before: number, after: number): number {
  return frame - before - after;
}

/** The layout offsets `placement` means: per axis a start offset, an end
 *  offset, both (a Fill axis), or an offset from the frame's middle
 *  (`centerLeft`/`centerTop`, which the layout puts on a whole pixel).
 *  `borders` are the frame's own border widths: offsets are measured from
 *  inside them. */
export function resolveAnchoring(
  placement: AnchoredPlacement,
  fill: { readonly x: boolean; readonly y: boolean },
  borders: Insets,
): Partial<LayoutState> {
  const out: { -readonly [K in keyof LayoutState]?: LayoutState[K] } = {};
  for (const axis of ["x", "y"] as const) {
    const value = placementAxis(placement, axis);
    const [near, far, middle] =
      axis === "x"
        ? (["left", "right", "centerLeft"] as const)
        : (["top", "bottom", "centerTop"] as const);
    const frame =
      axis === "x"
        ? inner(value.frame, borders.left, borders.right)
        : inner(value.frame, borders.top, borders.bottom);
    const end = frame - value.start - value.size;
    out[middle] = undefined;
    if (fill[axis]) {
      out[near] = px(value.start);
      out[far] = px(end);
    } else if (value.anchor === "start") {
      out[near] = px(value.start);
      out[far] = AUTO;
    } else if (value.anchor === "end") {
      out[near] = AUTO;
      out[far] = px(end);
    } else {
      // Where it started relative to the middle; the layout adds half the
      // frame as it is now.
      out[near] = AUTO;
      out[far] = AUTO;
      out[middle] = value.start - frame / 2;
    }
  }
  return out;
}
