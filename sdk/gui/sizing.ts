// Per-axis sizing — Figma auto layout's resizing modes as a closed value.
//
// Each axis of a widget is Fixed (a stored length), Hug (its content's size)
// or Fill (its container's space), each with an optional min and max. Fill
// keeps a content minimum unless an explicit min (including zero) overrides it,
// or the widget scrolls that axis itself or cuts its text with an ellipsis. The
// value says WHAT the widget wants; `resolveSizing` turns it into the flex /
// box primitives every renderer already realizes, given the container it
// sits in — which is why a widget holding a sizing re-resolves when it is
// re-parented or its container changes direction (widget-kernel.ts).
//
// Pure and DOM-free; bun-tested (sizing.test.ts).

import type { Length, LayoutState } from "../platform/renderer/types.ts";

export type SizingMode = "fixed" | "hug" | "fill";

/** Limits the resolved size never crosses, in pixels. */
export interface AxisBounds {
  /** The smallest size, in pixels. Overrides Fill's content minimum; zero lets a scrolling viewport shrink below its content. */
  readonly min?: number;
  /** The largest size, in pixels. */
  readonly max?: number;
}

/** How one axis of a widget is sized: fixed (a size), hug (its content's size) or fill (its container's space, at least its content minimum), with optional min and max. */
export type AxisSizing =
  | ({
      /** "fixed", "hug" or "fill". */
      readonly mode: "fixed";
      /** A fixed size, in pixels. */
      readonly size: number;
    } & AxisBounds)
  | ({ readonly mode: "hug" } & AxisBounds)
  /** `share` splits a row's (or column's) free space among its Fill
   *  children along the flow: 2 takes twice what 1 takes. Default 1. */
  | ({
      readonly mode: "fill";
      /** A Fill child's share of the free space (2 takes twice what 1 takes). */
      readonly share?: number;
    } & AxisBounds);

export interface WidgetSizing {
  readonly width?: AxisSizing;
  readonly height?: AxisSizing;
}

function bounded(value: AxisSizing, bounds: AxisBounds | undefined): AxisSizing {
  if (!bounds) return value;
  return {
    ...value,
    ...(bounds.min !== undefined ? { min: bounds.min } : {}),
    ...(bounds.max !== undefined ? { max: bounds.max } : {}),
  };
}

/** The three modes, as values: `widget.widthSizing(Sizing.fill())`. */
export const Sizing = {
  fixed: (size: number, bounds?: AxisBounds): AxisSizing =>
    bounded({ mode: "fixed", size }, bounds),
  hug: (bounds?: AxisBounds): AxisSizing => bounded({ mode: "hug" }, bounds),
  fill: (bounds?: AxisBounds & { readonly share?: number }): AxisSizing =>
    bounded(
      { mode: "fill", ...(bounds?.share !== undefined ? { share: bounds.share } : {}) },
      bounds,
    ),
} as const;

/** What the widget sits in, as far as sizing is concerned. */
export interface SizingContext {
  /** `row`/`column`: a flow container (flex); `grid`: a grid container
   *  (sized as `block`, but its rows stretch their items); `absolute`: the
   *  widget is positioned (Fill stretches between its left/right or
   *  top/bottom offsets); `block`: anything else (Fill is the container's
   *  full size). */
  readonly container: "row" | "column" | "grid" | "absolute" | "block";
  /** The flow container's cross-axis alignment (its `items`); a Hug child
   *  must not be stretched by `stretch`, the flex default. */
  readonly align?: "start" | "center" | "end" | "stretch" | "baseline";
  /** The container's own sizing: a Fill child of a container that Hugs the
   *  same axis has no space to fill, so it Hugs too (Figma's rule). Across a
   *  flow it still Fills: the container is as wide as its widest child, and
   *  the Fill child is as wide as the container. */
  readonly containerSizing?: WidgetSizing;
  /** The axes on which the widget may be smaller than its content: it
   *  scrolls them (a list, a tree, a `scrollY()` box), or its text ends in
   *  an ellipsis (across). Fill's content floor does not apply there: what
   *  does not fit is scrolled or cut (CSS's own rule for a scroll
   *  container's automatic minimum). */
  readonly shrinks?: { readonly width?: boolean; readonly height?: boolean };
  /** The axes on which the container's size comes from outside it: its
   *  sizing is Fixed, or Fill while its own container does not Hug that
   *  axis. Only there does a Fill that shrinks add nothing to the
   *  container's content minimum; a container that Hugs, or that is sized
   *  by older layout calls (no sizing), takes its size from its content, so
   *  the Fill keeps its content's size there. */
  readonly containerSized?: { readonly width?: boolean; readonly height?: boolean };
}

const px = (value: number): Length => ({ unit: "px", value });
const AUTO: Length = { unit: "auto" };
const FILL: Length = { unit: "fill" };
const CONTENT: Length = { unit: "content" };
const MIN_CONTENT: Length = { unit: "min-content" };
const NONE: Length = { unit: "none" };

/** The effective mode on one axis: Fill inside a Hug container Hugs, but not
 *  across its flow, where the other children give it a size to fill. */
export function effectiveMode(
  sizing: AxisSizing,
  axis: "width" | "height",
  context: SizingContext,
): SizingMode {
  const cross =
    (context.container === "row" && axis === "height") ||
    (context.container === "column" && axis === "width");
  if (sizing.mode === "fill" && !cross && context.containerSizing?.[axis]?.mode === "hug")
    return "hug";
  return sizing.mode;
}

/** The layout primitives `sizing` means in `context`. Only the fields the
 *  given axes own are written; an axis left undefined is untouched. */
export function resolveSizing(sizing: WidgetSizing, context: SizingContext): Partial<LayoutState> {
  const out: {
    -readonly [K in keyof LayoutState]?: LayoutState[K];
  } = {};
  const flow = context.container === "row" || context.container === "column";
  const mainAxis = context.container === "row" ? "width" : "height";
  for (const axis of ["width", "height"] as const) {
    const value = sizing[axis];
    if (!value) continue;
    const mode = effectiveMode(value, axis, context);
    const min = axis === "width" ? "minWidth" : "minHeight";
    // Fill's floor: its content's minimum, or nothing for a scrolling axis.
    const fillFloor = context.shrinks?.[axis] ? px(0) : MIN_CONTENT;
    const max = axis === "width" ? "maxWidth" : "maxHeight";
    out[max] = value.max !== undefined ? px(value.max) : NONE;
    if (flow && axis === mainAxis) {
      // Along the flow: Fill shares the free space; Hug and Fixed keep their
      // own size and never shrink below it.
      if (mode === "fill") {
        out.grow = value.mode === "fill" ? (value.share ?? 1) : 1;
        out.shrink = 1;
        out.basis = px(0);
        // A Fill that shrinks (cut with an ellipsis, or scrolling) adds
        // nothing to the content minimum of a container sized from outside
        // either: a zero size (the basis decides its laid-out size) keeps a
        // long line from pushing the controls after it out of a bar. A
        // container sized by its content keeps the line's size.
        const zero =
          context.shrinks?.[axis] && context.containerSized?.[axis] && value.min === undefined;
        out[axis] = zero ? px(0) : AUTO;
        out[min] = value.min !== undefined ? px(value.min) : fillFloor;
      } else {
        out.grow = 0;
        out.shrink = 0;
        out.basis = AUTO;
        out[axis] = mode === "fixed" && value.mode === "fixed" ? px(value.size) : AUTO;
        out[min] = value.min !== undefined ? px(value.min) : AUTO;
      }
      continue;
    }
    if (flow) {
      // Across the flow: Fill stretches; Hug takes its content's size even
      // when the container stretches its children.
      const stretches = context.align === undefined || context.align === "stretch";
      out.alignSelf = mode === "fill" ? "stretch" : mode === "hug" && stretches ? "start" : "auto";
      out[axis] = mode === "fixed" && value.mode === "fixed" ? px(value.size) : AUTO;
      out[min] = value.min !== undefined ? px(value.min) : mode === "fill" ? fillFloor : AUTO;
      continue;
    }
    // Fill keeps its content legible in every container. An explicit minimum
    // (including zero, for a scrolling viewport) overrides that floor.
    out[min] = value.min !== undefined ? px(value.min) : mode === "fill" ? fillFloor : AUTO;
    if (context.container === "grid" && axis === "height") {
      // A grid stretches an item across its row like a column stretches
      // across: Hug takes its content's height there too (the designer
      // and the run window then agree; both are this rule).
      const stretches = context.align === undefined || context.align === "stretch";
      out.alignSelf = mode === "hug" && stretches ? "start" : "auto";
    }
    if (mode === "fixed" && value.mode === "fixed") out[axis] = px(value.size);
    else if (context.container === "absolute")
      // Positioned: Fill is "stretch between my offsets" (the caller sets
      // both), Hug is shrink-to-fit.
      out[axis] = mode === "fill" ? AUTO : CONTENT;
    else out[axis] = mode === "fill" ? FILL : axis === "width" ? CONTENT : AUTO;
  }
  return out;
}
