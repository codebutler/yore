// Popover / Menu placement math — the PURE positioning core (host realm,
// pc-ui-dom; no DOM access, headless-testable). Given an anchor rect, the
// popover's measured size, a requested placement, and the viewport, it returns
// the final {x, y} plus the placement actually used after flip-on-overflow.
// Spec §Widget catalog: Popover has 12 placements; v1 js/menu.js does the same
// "flip near an edge + clamp inside the viewport" so a popup never renders
// off-screen. The Popover/Menu host wiring measures the rects and calls this.
//
// Placement grammar: a side ("top"|"bottom"|"left"|"right") optionally suffixed
// with an alignment ("-start"|"-end"); the bare side is center alignment. That
// is 4 sides × 3 alignments = the 12 positions.

export type Side = "top" | "bottom" | "left" | "right";
export type Align = "start" | "center" | "end";
export type Placement = Side | `${Side}-start` | `${Side}-end`;

// Narrowing helper: the four valid Side strings as a const tuple so
// isSide() has an exact membership test without any unsafe cast.
const SIDES = ["top", "bottom", "left", "right"] as const satisfies readonly Side[];
function isSide(s: string): s is Side {
  // ReadonlyArray<Side>.includes requires Side, not string; widen to string[]
  // so an arbitrary string argument compiles — narrowest correct host type.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return (SIDES as readonly string[]).includes(s);
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface PlacementResult {
  x: number;
  y: number;
  // The placement actually used — the side may differ from the request when
  // flipped to avoid overflow; the alignment is preserved.
  placement: Placement;
  // When the popover is taller than the available space on the chosen side
  // (neither side fully fits), the caller should cap the popover to this
  // height and enable overflow-y scroll (v1 menu.js max-height fallback).
  // Absent when the popover fits the chosen side without capping.
  maxHeight?: number;
}

export function parsePlacement(p: Placement): { side: Side; align: Align } {
  const dash = p.indexOf("-");
  if (dash < 0) {
    // No dash: p must be a bare Side by the Placement union definition, but
    // String.indexOf returns a number so TS can't narrow the union directly.
    if (isSide(p)) return { side: p, align: "center" };
    // Unreachable at runtime given a well-typed caller; guards against any
    // future widening of Placement.
    throw new Error(`invalid placement: ${p}`);
  }
  const sidePart = p.slice(0, dash);
  const alignPart = p.slice(dash + 1);
  // .slice() returns string; validate both parts explicitly.
  if (!isSide(sidePart)) throw new Error(`invalid placement side: ${sidePart}`);
  const align: Align = alignPart === "start" || alignPart === "end" ? alignPart : "center";
  return { side: sidePart, align };
}

// AlignEdge is Align minus the center default — used so the template-literal
// type `${Side}-${AlignEdge}` resolves to the exact subset of Placement.
type AlignEdge = Exclude<Align, "center">;

function formatPlacement(side: Side, align: Align): Placement {
  if (align === "center") return side;
  // align is narrowed to AlignEdge here; `${Side}-${AlignEdge}` ⊆ Placement.
  const result: `${Side}-${AlignEdge}` = `${side}-${align}`;
  return result;
}

const OPPOSITE: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };

// Primary-axis coordinate for a side (the popover edge offset by `gap` from the
// anchor). Returns the popover's top (for top/bottom) or left (for left/right).
function primaryCoord(side: Side, anchor: Rect, size: Size, gap: number): number {
  switch (side) {
    case "bottom":
      return anchor.y + anchor.height + gap;
    case "top":
      return anchor.y - size.height - gap;
    case "right":
      return anchor.x + anchor.width + gap;
    case "left":
      return anchor.x - size.width - gap;
  }
}

// Does `side` fit within the viewport at its primary coordinate?
function sideFits(side: Side, anchor: Rect, size: Size, viewport: Size, gap: number): boolean {
  const c = primaryCoord(side, anchor, size, gap);
  if (side === "top" || side === "bottom") return c >= 0 && c + size.height <= viewport.height;
  return c >= 0 && c + size.width <= viewport.width;
}

// Cross-axis coordinate for an alignment. For top/bottom the cross axis is x
// (aligned to the anchor's horizontal span); for left/right it is y.
function crossCoord(side: Side, align: Align, anchor: Rect, size: Size): number {
  const horizontal = side === "top" || side === "bottom";
  const anchorStart = horizontal ? anchor.x : anchor.y;
  const anchorExtent = horizontal ? anchor.width : anchor.height;
  const sizeExtent = horizontal ? size.width : size.height;
  switch (align) {
    case "start":
      return anchorStart;
    case "end":
      return anchorStart + anchorExtent - sizeExtent;
    case "center":
      return anchorStart + (anchorExtent - sizeExtent) / 2;
  }
}

function clamp(v: number, min: number, max: number): number {
  // If the popover is larger than the available span, pin to min (top/left).
  if (max < min) return min;
  return Math.min(Math.max(v, min), max);
}

// Resolve the final position. `gap` is the offset between anchor and popover;
// `pad` keeps the popover off the viewport edge after clamping.
//
// When the popover is taller than the available height on the chosen side and
// neither side fully fits, `maxHeight` is returned — the caller should apply
// it as a style cap + overflow-y:auto so the content scrolls rather than
// overflowing the viewport (v1 menu.js fallback).
export function computePlacement(
  anchor: Rect,
  size: Size,
  placement: Placement,
  viewport: Size,
  gap = 6,
  pad = 4,
): PlacementResult {
  const { side: requested, align } = parsePlacement(placement);

  // Flip to the opposite side if the requested side overflows AND the opposite
  // fits (matches v1's flip-near-an-edge). Otherwise keep the requested side
  // (clamping below still keeps it on-screen).
  let side = requested;
  if (!sideFits(requested, anchor, size, viewport, gap) && sideFits(OPPOSITE[requested], anchor, size, viewport, gap)) {
    side = OPPOSITE[requested];
  }

  const horizontal = side === "top" || side === "bottom";
  const primary = primaryCoord(side, anchor, size, gap);
  const cross = crossCoord(side, align, anchor, size);

  let x: number;
  let y: number;
  if (horizontal) {
    y = clamp(primary, pad, viewport.height - size.height - pad);
    x = clamp(cross, pad, viewport.width - size.width - pad);
  } else {
    x = clamp(primary, pad, viewport.width - size.width - pad);
    y = clamp(cross, pad, viewport.height - size.height - pad);
  }

  // When neither side fully fits a top/bottom popover, compute the available
  // height on the chosen side so the caller can cap + scroll. For left/right
  // placements the analogous width cap is not needed by any current caller.
  let maxHeight: number | undefined;
  if ((side === "top" || side === "bottom") && !sideFits(side, anchor, size, viewport, gap)) {
    const available = side === "bottom"
      ? viewport.height - anchor.y - anchor.height - gap - pad
      : anchor.y - gap - pad;
    if (available > 0 && available < size.height) {
      maxHeight = available;
    }
  }

  return { x, y, placement: formatPlacement(side, align), ...(maxHeight != null ? { maxHeight } : {}) };
}
