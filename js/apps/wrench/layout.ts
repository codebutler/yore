// Layout rules for Row/Column children and anchors — pure, bun-tested.
//
// Row and Column controls FLOW their children (the toolkit's row/column box
// does the layout, at design and at run time); each child says how it is
// sized along the flow: Fixed (its Width in a Row, Height in a Column),
// Fill (takes the free space and stretches across), or Grow (a Weight share
// of the free space). Everything else is placed at Left/Top and may be
// ANCHORED to any of its container's edges: when the container (the form, a
// GroupBox, a PictureBox) changes size, an anchored edge keeps its distance.

import type { PropValue } from "./controls/types.ts";

export type Sizing = "fixed" | "fill" | "grow";
export const SIZINGS: readonly Sizing[] = ["fixed", "fill", "grow"];

export interface FlowProps {
  readonly direction: "row" | "column";
  readonly gap: number;
  readonly padding: number;
  readonly justify: "start" | "center" | "end" | "between";
  readonly align: "start" | "center" | "end" | "stretch";
}

const JUSTIFY = ["start", "center", "end", "between"] as const;
const ALIGN = ["start", "center", "end", "stretch"] as const;

function pick<T extends string>(value: PropValue, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

function count(value: PropValue, fallback: number): number {
  if (value === null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

/** A Row's or Column's layout from its props. */
export function flowOf(
  direction: "row" | "column",
  props: Readonly<Record<string, PropValue>>,
): FlowProps {
  return {
    direction,
    gap: count(props.spacing ?? null, 6),
    padding: count(props.padding ?? null, 6),
    justify: pick(props.justify ?? null, JUSTIFY, "start"),
    align: pick(props.align ?? null, ALIGN, "start"),
  };
}

export function sizingOf(props: Readonly<Record<string, PropValue>>): Sizing {
  return pick(props.sizing ?? null, SIZINGS, "fixed");
}

/** How a flowed child sizes: `grow` 0 keeps its size along the flow;
 *  `stretch` fills across (Fill, or the container's Align = Stretch). */
export function flexOf(
  props: Readonly<Record<string, PropValue>>,
  flow: FlowProps,
): { grow: number; stretch: boolean } {
  const sizing = sizingOf(props);
  const weight = Math.max(0.1, count(props.weight ?? null, 1) || 1);
  return {
    grow: sizing === "fill" ? 1 : sizing === "grow" ? weight : 0,
    stretch: sizing === "fill" || flow.align === "stretch",
  };
}

/** Which of Width/Height a flowed child's own value still decides. */
export function flowedSizeKeys(
  props: Readonly<Record<string, PropValue>>,
  flow: FlowProps,
): { width: boolean; height: boolean } {
  const { grow, stretch } = flexOf(props, flow);
  const row = flow.direction === "row";
  const main = grow === 0;
  const cross = !stretch;
  return row ? { width: main, height: cross } : { width: cross, height: main };
}

// ── Anchors ──────────────────────────────────────────────────────────────

export interface Anchors {
  readonly left: boolean;
  readonly top: boolean;
  readonly right: boolean;
  readonly bottom: boolean;
}

export const DEFAULT_ANCHOR = "top left";

/** An Anchor value: the edges it holds, space-separated in this order
 *  ("top left", "top bottom left right", "none"). */
export function parseAnchor(value: PropValue): Anchors {
  const words = typeof value === "string" ? value.split(/\s+/) : ["top", "left"];
  return {
    top: words.includes("top"),
    bottom: words.includes("bottom"),
    left: words.includes("left"),
    right: words.includes("right"),
  };
}

export function anchorValue(a: Anchors): string {
  const words = [a.top && "top", a.bottom && "bottom", a.left && "left", a.right && "right"].filter(
    Boolean,
  );
  return words.length ? words.join(" ") : "none";
}

/** Every combination, for the Anchor dropdown (the common ones first). */
export const ANCHOR_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  ["top left", "Top, Left"],
  ["top right", "Top, Right"],
  ["bottom left", "Bottom, Left"],
  ["bottom right", "Bottom, Right"],
  ["top left right", "Top, Left, Right"],
  ["bottom left right", "Bottom, Left, Right"],
  ["top bottom left", "Top, Bottom, Left"],
  ["top bottom right", "Top, Bottom, Right"],
  ["top bottom left right", "All four edges"],
  ["left right", "Left, Right"],
  ["top bottom", "Top, Bottom"],
  ["top", "Top"],
  ["bottom", "Bottom"],
  ["left", "Left"],
  ["right", "Right"],
  ["none", "None (keeps its place in the middle)"],
].map(([value, label]) => ({ value: value!, label: label! }));

export interface Box4 {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface Size2 {
  readonly width: number;
  readonly height: number;
}

/** Where an anchored child goes when its container changes from `was` to
 *  `now`: an anchored edge keeps its distance to that side; anchored to
 *  both, it stretches; to neither, it keeps its place relative to the
 *  middle (moves by half). Sizes never go below `min`. */
export function anchoredRect(
  rect: Box4,
  anchors: Anchors,
  was: Size2,
  now: Size2,
  min: Size2 = { width: 1, height: 1 },
): Box4 {
  const dw = now.width - was.width,
    dh = now.height - was.height;
  const axis = (start: number, size: number, near: boolean, far: boolean, d: number, lo: number) =>
    near && far
      ? { start, size: Math.max(lo, size + d) }
      : far
        ? { start: start + d, size }
        : near
          ? { start, size }
          : { start: start + d / 2, size };
  const h = axis(rect.x, rect.width, anchors.left, anchors.right, dw, min.width);
  const v = axis(rect.y, rect.height, anchors.top, anchors.bottom, dh, min.height);
  return {
    x: Math.round(h.start),
    y: Math.round(v.start),
    width: Math.round(h.size),
    height: Math.round(v.size),
  };
}
