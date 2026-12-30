import { defined as checkedInvariant } from "../invariants.ts";
// Layout rules for sizing and anchors — pure, bun-tested.
//
// Every control sizes each axis one of three ways (Figma auto layout's
// resizing modes, the toolkit's `Sizing`): Fixed (its Width / Height), Hug
// (its content's size — VB's AutoSize; a Row, Column or Frame Hugs its
// children) or Fill (its container's space). In a Row or Box, Fill along
// the flow shares the free space with the other Fill children and Fill
// across it stretches. Placed at Left/Top (on the form, in a Frame or a
// Box), Fill stretches to the container keeping the margins it was
// drawn with — what anchoring to both edges used to say.
//
// Anchor says the rest: which ONE edge of its container a Fixed or Hug
// control follows on each axis when the container changes size (left or
// right, top or bottom; neither keeps its place relative to the middle).
// A Fill axis follows both edges, so there is exactly one way to stretch.
// At run time the toolkit's anchoring does the following (Widget.anchored,
// sdk/gui/anchoring.ts — `axisAnchors` maps Anchor onto it); `anchoredRect`
// is the designer's model edit, the same rule applied to stored rectangles.

import type { PropValue } from "./controls/types.ts";
import type { DesignFlowRows } from "../bindings/designer.ts";
import { validFrTracks } from "../../gui/internal/grid-tracks.ts";

import { Sizing, type AxisSizing } from "../../gui/sizing.ts";
import type { AxisAnchor } from "../../gui/anchoring.ts";

// A grid's Row Sizes rule, for the designer's edit check.
export { parseFrTracks } from "../../gui/internal/grid-tracks.ts";

export type SizingMode = "fixed" | "hug" | "fill";
export const SIZING_MODES: readonly SizingMode[] = ["fixed", "hug", "fill"];
export const SIZING_OPTIONS: readonly { readonly value: SizingMode; readonly label: string }[] = [
  { value: "fixed", label: "Fixed" },
  { value: "hug", label: "Hug" },
  { value: "fill", label: "Fill" },
];
export type Axis = "width" | "height";

/** The stored key of an axis's mode. */
export const SIZING_KEY = { width: "widthSizing", height: "heightSizing" } as const;

export interface ControlModes {
  readonly width: SizingMode;
  readonly height: SizingMode;
}

export type FlowDirection = "row" | "column" | "grid";

export interface FlowProps {
  readonly direction: FlowDirection;
  /** A grid flow's column count. */
  readonly columns: number;
  /** A grid flow's Row Sizes ("1 1 2"), when it has any. */
  readonly rowSizes?: string;
  readonly gap: number;
  readonly padding: number;
  readonly justify: "start" | "center" | "end" | "between" | "around";
  readonly align: "start" | "center" | "end" | "stretch" | "baseline";
}

const JUSTIFY = ["start", "center", "end", "between", "around"] as const;
const ALIGN = ["start", "center", "end", "stretch", "baseline"] as const;

function pick<T extends string>(value: PropValue, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? (value as T) : fallback;
}

function count(value: PropValue, fallback: number): number {
  if (value === null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

/** The flow a placed container's own rows name (`@wren-container flow=`, a
 *  Box's Flow), or null for one that stays placed. */
export function flowDirection(
  props: Readonly<Record<string, PropValue>>,
  by: DesignFlowRows | undefined,
): FlowDirection | null {
  const value = by ? (props[by.direction] ?? null) : null;
  return value === "row" || value === "column" || value === "grid" ? value : null;
}

/** A flowing container's layout from its props (`by`: the rows its
 *  `@wren-container` names for a grid's columns and row shares). */
export function flowOf(
  direction: FlowDirection,
  props: Readonly<Record<string, PropValue>>,
  by?: DesignFlowRows,
): FlowProps {
  const rowSizes = by?.rowSizes !== undefined ? props[by.rowSizes] : undefined;
  return {
    direction,
    columns: Math.max(
      1,
      Math.floor(count(by?.columns !== undefined ? (props[by.columns] ?? null) : null, 1)),
    ),
    // Only a grid has rows to size; a value the Box refuses is not carried.
    ...(direction === "grid" &&
    typeof rowSizes === "string" &&
    rowSizes.trim() !== "" &&
    validFrTracks(rowSizes)
      ? { rowSizes }
      : {}),
    // The Box's own members (the toolkit Box's row/column defaults).
    gap: count(props.gap ?? null, 0),
    padding: count(props.padding ?? null, 0),
    justify: pick(props.justify ?? null, JUSTIFY, "start"),
    align: pick(props.items ?? null, ALIGN, "center"),
  };
}

/** One axis's mode (absent: Fixed). */
export function axisMode(props: Readonly<Record<string, PropValue>>, axis: Axis): SizingMode {
  return pick(props[SIZING_KEY[axis]] ?? null, SIZING_MODES, "fixed");
}

export function modesOf(props: Readonly<Record<string, PropValue>>): ControlModes {
  return { width: axisMode(props, "width"), height: axisMode(props, "height") };
}

/** The modes the layout realizes: a Frame or Box places its
 *  controls at Left/Top, so the layout cannot size it to them — the form
 *  model does (form-model.ts fitHuggingBoxes) and its Hug is laid out as
 *  that Fixed size. */
export function realizedModes(modes: ControlModes, placesChildren: boolean): ControlModes {
  if (!placesChildren) return modes;
  return {
    width: modes.width === "hug" ? "fixed" : modes.width,
    height: modes.height === "hug" ? "fixed" : modes.height,
  };
}

/** The toolkit sizing of a control's host, per axis: Fixed at its stored
 *  size; a Fill axis bounded below by `min` (a placed control's stretch
 *  stops at its type's minimum size). */
export function hostSizing(
  modes: ControlModes,
  size: { readonly width: number; readonly height: number },
  min?: { readonly width: number; readonly height: number },
): { readonly width: AxisSizing; readonly height: AxisSizing } {
  const axis = (mode: SizingMode, n: number, lo: number | undefined): AxisSizing =>
    mode === "fill"
      ? Sizing.fill(lo === undefined ? undefined : { min: lo })
      : mode === "hug"
        ? Sizing.hug()
        : Sizing.fixed(n);
  return {
    width: axis(modes.width, size.width, min?.width),
    height: axis(modes.height, size.height, min?.height),
  };
}

/** Which of Width/Height the stored value decides: the Fixed axes. */
export function fixedAxes(props: Readonly<Record<string, PropValue>>): {
  width: boolean;
  height: boolean;
} {
  const m = modesOf(props);
  return { width: m.width === "fixed", height: m.height === "fixed" };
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
 *  ("top left", "bottom right", "none"). At most one edge per axis counts —
 *  stretching is Fill's job — so "left right" reads as left. */
export function parseAnchor(value: PropValue): Anchors {
  const words = typeof value === "string" ? value.split(/\s+/) : ["top", "left"];
  const top = words.includes("top"),
    left = words.includes("left");
  return {
    top,
    bottom: !top && words.includes("bottom"),
    left,
    right: !left && words.includes("right"),
  };
}

export function anchorValue(a: Anchors): string {
  const words = [a.top && "top", a.bottom && "bottom", a.left && "left", a.right && "right"].filter(
    Boolean,
  );
  return words.length ? words.join(" ") : "none";
}

/** The edges a control holds: its Anchor's pins, and both edges on a Fill
 *  axis. */
export function effectiveAnchors(props: Readonly<Record<string, PropValue>>): Anchors {
  const pins = parseAnchor(props.anchor ?? null);
  const modes = modesOf(props);
  return modes.width === "fill" || modes.height === "fill"
    ? {
        ...pins,
        ...(modes.width === "fill" ? { left: true, right: true } : {}),
        ...(modes.height === "fill" ? { top: true, bottom: true } : {}),
      }
    : pins;
}

/** A placed control's anchors as the toolkit's per-axis anchors
 *  (sdk/gui/anchoring.ts): the edge it follows on each axis, or "center"
 *  for neither. A Fill axis follows both edges whatever this says. */
export function axisAnchors(props: Readonly<Record<string, PropValue>>): {
  readonly horizontal: AxisAnchor;
  readonly vertical: AxisAnchor;
} {
  const pins = parseAnchor(props.anchor ?? null);
  return {
    horizontal: pins.left ? "start" : pins.right ? "end" : "center",
    vertical: pins.top ? "start" : pins.bottom ? "end" : "center",
  };
}

/** What `leadControl` reads of a control. */
export interface LeadCandidate {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly props: Readonly<Record<string, PropValue>>;
}

/** The control a surface (a UserControl's, a list row's) takes its size
 *  from, or null. That is its only top-level control, when it sits in the
 *  top-left corner, hugs its content on some axis and, where it fills, was
 *  drawn as wide or tall as the surface. It is laid out in flow, so the
 *  surface that hugs is as tall as its text makes it; every other control is
 *  placed, and a surface of placed controls has only its designed size.
 *  `modes` are the axes as the control really lays them out. */
export function leadControl<C extends LeadCandidate>(
  top: readonly C[],
  frame: { readonly width: number; readonly height: number },
  modes: (control: C) => ControlModes,
): C | null {
  const only = top.length === 1 ? top[0] : undefined;
  if (!only || only.x !== 0 || only.y !== 0) return null;
  const anchors = axisAnchors(only.props);
  if (anchors.horizontal !== "start" || anchors.vertical !== "start") return null;
  const { width, height } = modes(only);
  if (width !== "hug" && height !== "hug") return null;
  if (width === "fill" && only.width !== frame.width) return null;
  if (height === "fill" && only.height !== frame.height) return null;
  return only;
}

/** Every pin combination, for the Anchor dropdown (the common ones first). */
export const ANCHOR_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  ["top left", "Top, Left"],
  ["top right", "Top, Right"],
  ["bottom left", "Bottom, Left"],
  ["bottom right", "Bottom, Right"],
  ["top", "Top (centred across)"],
  ["bottom", "Bottom (centred across)"],
  ["left", "Left (centred down)"],
  ["right", "Right (centred down)"],
  ["none", "None (keeps its place in the middle)"],
].map(([value, label]) => ({
  value: checkedInvariant(value, "required value"),
  label: checkedInvariant(label, "required label"),
}));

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
