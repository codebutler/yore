import type { LayoutState, PaintState, ShadowState } from "./types.ts";

/** Shared frame metrics; the bottom rule is an overlay inside the body. */
export const FRAME_EDGE = {
  width: 1,
  pattern: "solid",
  color: { token: "accent", opacity: 0.55 },
} as const;
export const FRAME_SHADOW = {
  offsetX: 2,
  offsetY: 2,
  blur: 0,
  spread: 0,
  color: { token: "accent", opacity: 0.2 },
} as const satisfies ShadowState;
export const FRAME_DEFAULTS = {
  layout: { boxSizing: "border-box", overflowX: "hidden", overflowY: "hidden" },
  paint: {
    borderTop: FRAME_EDGE,
    borderLeft: FRAME_EDGE,
    borderRight: FRAME_EDGE,
    background: { token: "window" },
    shadow: FRAME_SHADOW,
  },
} as const satisfies { layout: LayoutState; paint: PaintState };

/** Settled opacity for an ordinary visible inactive Window. */
export const FRAME_INACTIVE_OPACITY = 0.92;

/** Content sizing shared by semantic bodies and the transitional DOM wrapper. */
export const WINDOW_BODY_LAYOUT = {
  boxSizing: "border-box",
  mode: "column",
  grow: 1,
  shrink: 1,
  basis: { unit: "auto" },
  width: { unit: "percent", value: 100 },
  minWidth: { unit: "px", value: 0 },
  minHeight: { unit: "px", value: 0 },
} as const satisfies LayoutState;

/** Private frame-owned viewport around the authored WindowBody content. */
export const WINDOW_BODY_VIEWPORT_LAYOUT = {
  mode: "column",
  overflowX: "hidden",
  overflowY: "hidden",
  grow: 1,
  shrink: 1,
  basis: { unit: "auto" },
  minWidth: { unit: "px", value: 0 },
  minHeight: { unit: "px", value: 0 },
} as const satisfies LayoutState;

export const FRAME_INACTIVE_PAINT = {
  background: { rgb: [0, 0, 0], opacity: 0 },
  linearGradient: undefined,
  repeatingLinearGradient: undefined,
} as const satisfies PaintState;

// Geometry from the checked-in pixelarticons/close.svg and hackernoon/regular/expand.svg.
// Both renderers use these paths for the hover marks.
export const FRAME_CONTROL_PATHS = {
  close:
    "M7 19H5V17H7V19ZM19 19H17V17H19V19ZM9 15V17H7V15H9ZM17 17H15V15H17V17ZM11 15H9V13H11V15ZM15 15H13V13H15V15ZM13 13H11V11H13V13ZM11 11H9V9H11V11ZM15 11H13V9H15V11ZM9 9H7V7H9V9ZM17 9H15V7H17V9ZM7 7H5V5H7V7ZM19 7H17V5H19V7Z",
  maximize:
    "M9 1V3H3V9H1V2H2V1ZM9 21V23H2V22H1V15H3V21ZM23 15V22H22V23H15V21H21V15ZM23 2V9H21V3H15V1H22V2Z",
} as const;
export const FRAME_CONTROL_RULE = { inset: 2, thickness: 1, collapsedOffset: 2 } as const;

/** The resize grip's three diagonal marks, centred in the handle: a
 *  `size`-unit square, stroked `strokeWidth` wide in the scheme's colour.
 *  Both renderers draw from this one description. */
export const FRAME_RESIZE_GRIP_MARKS = {
  size: 10,
  path: "M2 9 L9 2 M5 9 L9 5 M8 9 L9 8",
  strokeWidth: 1,
  light: { rgb: [0x28, 0x48, 0x70], opacity: 0.6 },
  dark: { rgb: [0xa0, 0xc8, 0xff], opacity: 0.5 },
} as const;

const resizeGrip = (scheme: "light" | "dark") => {
  const marks = FRAME_RESIZE_GRIP_MARKS;
  const { rgb, opacity } = marks[scheme];
  const stroke = `%23${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  return `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${marks.size} ${marks.size}'><path stroke='${stroke}' stroke-opacity='${opacity}' stroke-width='${marks.strokeWidth}' fill='none' d='${marks.path}'/></svg>")`;
};

/** Diagonal grip marks for the DOM resize handle. `light-dark()` picks the pair. */
export const FRAME_RESIZE_GRIP = {
  light: resizeGrip("light"),
  dark: resizeGrip("dark"),
} as const;
