import type { LayoutState, PaintState, ShadowState, ThemeColor } from "./types.ts";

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
/** A sheet's edge, a window-coloured gap, and a second accent rule outside
 * its border box. The hard drop shadow sits beyond the ring. First shadow
 * paints on top, as in CSS. */
export const FRAME_SHEET_SHADOWS = [
  { offsetX: 0, offsetY: 0, blur: 0, spread: 1, color: { token: "window" } },
  { offsetX: 0, offsetY: 0, blur: 0, spread: 2, color: FRAME_EDGE.color },
  { offsetX: 4, offsetY: 4, blur: 0, spread: 0, color: { token: "accent", opacity: 0.25 } },
] as const satisfies readonly ShadowState[];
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

// A paper window (a sticky note) draws its frame in its own accent: the
// palette swaps `accent` for the paper's. Both renderers paint these; the
// shared chrome (buildWindowChrome) carries the pill and close button, and
// the renderers apply the active titlebar from the frame's active state.
const WHITE = { rgb: [255, 255, 255], opacity: 1 } as const;
const BLACK = { rgb: [0, 0, 0], opacity: 1 } as const;
const ACCENT = { token: "accent", opacity: 1 } as const;
const paperTint = (light: number, dark: number): ThemeColor => ({
  light: { mix: [ACCENT, WHITE], ratio: light },
  dark: { mix: [ACCENT, BLACK], ratio: dark },
});
const stripe = (opacity: number) => {
  const color = { token: "accent", opacity } as const;
  return {
    angleDegrees: 0,
    stops: [
      { color: { rgb: [0, 0, 0], opacity: 0 }, position: { unit: "px", value: 0 } },
      { color: { rgb: [0, 0, 0], opacity: 0 }, position: { unit: "px", value: 1 } },
      { color, position: { unit: "px", value: 1 } },
      { color, position: { unit: "px", value: 2 } },
    ],
  } as const;
};
/** The titlebar's pin-stripes: 1px of nothing, then 1px of accent, running
 *  up from the bottom of the bar's padding box (above its bottom rule), so the
 *  row just above the rule is clear. Every renderer draws them from these
 *  stops and that origin. */
export const FRAME_TITLEBAR = {
  stripes: stripe(0.25),
  rule: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.55 } },
} as const satisfies {
  stripes: NonNullable<PaintState["repeatingLinearGradient"]>;
  rule: NonNullable<PaintState["borderBottom"]>;
};

export const FRAME_PAPER = {
  /** The title pill: a tint of the paper's accent, and its text. */
  title: paperTint(0.22, 0.28),
  titleText: { light: ACCENT, dark: { mix: [ACCENT, WHITE], ratio: 0.6 } },
  /** The close button, and its mark. */
  close: paperTint(0.18, 0.28),
  closeBorder: { token: "accent", opacity: 0.75 },
  closeMark: ACCENT,
  /** The active window's titlebar: its stripes and rule stronger, so the
   *  accent reads as a coloured header strip. */
  activeTitlebar: {
    repeatingLinearGradient: stripe(0.5),
    borderBottom: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.75 } },
  },
} as const satisfies {
  title: ThemeColor;
  titleText: ThemeColor;
  close: ThemeColor;
  closeBorder: ThemeColor;
  closeMark: ThemeColor;
  activeTitlebar: PaintState;
};

/** Phone mode: the rule a window in a cluster may ask for above itself. */
export const FRAME_MOBILE_SEPARATOR = {
  subtle: { token: "accent", opacity: 0.35 },
  strong: { token: "accent", opacity: 0.55 },
} as const satisfies Record<string, ThemeColor>;

/** The close control of a window with unsaved changes (`unsaved` frame
 *  state): a red wash under the button, deeper while it is pressed, and a red
 *  close mark. Both renderers paint it from these values. */
const UNSAVED_RED = { rgb: [200, 60, 60], opacity: 1 } as const;
export const FRAME_UNSAVED_CLOSE = {
  mark: UNSAVED_RED,
  background: { mix: [UNSAVED_RED, { token: "button" }], ratio: 0.28 },
  pressedBackground: { mix: [UNSAVED_RED, { token: "button" }], ratio: 0.38 },
} as const satisfies Record<string, ThemeColor>;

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
