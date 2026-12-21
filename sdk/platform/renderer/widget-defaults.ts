// Semantic defaults shared by renderer implementations. DOM projects these
// values into its recipe stylesheet; raster renderers resolve the same values.
import { CHECK_CONTROL_DEFAULTS } from "./check-control-defaults.ts";
import { focusRingOutline } from "./focus-ring.ts";
import type {
  FocusRingPlacement,
  LayoutState,
  NamedPaintStates,
  PaintRecipe,
  PaintRefinementState,
  PaintState,
  PreviewState,
  ThemeColor,
  WidgetKind,
  WidgetState,
} from "./types.ts";

/** The colour text and icons inherit when no widget names one: the desktop's
 *  foreground at 90%. The DOM renderer writes it on each mount target; a
 *  raster renderer seeds its scene walk with it, so both start from the same
 *  ink. Its type twin is `WINDOW_TYPOGRAPHY` (`font-assets.ts`). */
export const WINDOW_FOREGROUND = {
  token: "foreground",
  opacity: 0.9,
} as const satisfies ThemeColor;

export const ICON_LAYOUT_DEFAULTS = {
  width: { unit: "em", value: 1 },
  height: { unit: "em", value: 1 },
  grow: 0,
  shrink: 0,
} as const satisfies LayoutState;

/** The latched look of a button held down, selected or with its menu open. */
const LATCHED_LOOK = {
  background: { token: "accent", opacity: 0.22 },
  border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.7 } },
} as const satisfies PaintRefinementState;

export const BUTTON_DEFAULTS = {
  washStates: true,
  layout: {
    boxSizing: "border-box",
    verticalAlignment: "middle",
    align: "center",
    justify: "center",
    minWidth: { unit: "px", value: 72 },
    padding: { top: 3, right: 16, bottom: 3, left: 16 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "foreground", opacity: 0.55 } },
    radius: 0,
    background: { token: "button" },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: {
      align: "center",
      size: 15,
      letterSpacing: 0.05,
      lineHeight: { unit: "px", value: 18 },
    },
    cursor: "pointer",
    states: {
      hover: {
        background: { token: "accent", opacity: 0.12 },
        border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.7 } },
        foreground: { token: "accent", opacity: 1 },
      },
      pressed: {
        background: { token: "accent", opacity: 0.12 },
        border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.7 } },
        foreground: { token: "accent", opacity: 1 },
      },
      focus: { focusRing: "inside" },
    },
  },
  // A button held down or marked selected shows it latched (the tool
  // button's look), so a program that only sets the state gets a visible one.
  semanticPressed: LATCHED_LOOK,
  semanticSelected: LATCHED_LOOK,
  // Disabled controls still receive hover observations; activation is rejected by input policy.
  disabled: { opacity: 0.4, cursor: "not-allowed", pointerEvents: "auto" },
} as const satisfies {
  washStates: true;
  layout: LayoutState;
  paint: PaintState;
  semanticPressed: PaintRefinementState;
  semanticSelected: PaintRefinementState;
  disabled: PaintState;
};

export interface WidgetRecipeDefaults {
  readonly layout: LayoutState;
  readonly paint: PaintState;
  readonly disabled?: PaintState;
  /** Its state backgrounds wash over an authored background instead of losing to it. */
  readonly washStates?: true;
  /** Any focus, pointer or keyboard (`:focus`): a text field's ring. */
  readonly focused?: PaintRefinementState;
  /** Focus anywhere inside (`:focus-within`). */
  readonly focusWithin?: PaintRefinementState;
  readonly semanticPressed?: PaintRefinementState;
  readonly semanticSelected?: PaintRefinementState;
  /** An accepted file drag is over the widget (`InteractionState.fileDropActive`),
   *  over `FILE_DROP_ACTIVE`. */
  readonly fileDropActive?: PaintRefinementState;
  /** Geometry that changes with semantic selection (a connected tab rises
   *  above its neighbours and overhangs the rule under the strip). Merged
   *  over `layout`, under the widget's authored layout. */
  readonly semanticSelectedLayout?: LayoutState;
  readonly disabledDirectIcon?: PaintState;
  /** A menu button whose menu is open, over authored paint (an icon face's
   *  clear background included): the button holds down. */
  readonly menuOpen?: PaintRefinementState;
  readonly disabledHover?: PaintRefinementState;
  readonly firstSibling?: PaintState;
  readonly lastSibling?: PaintState;
  readonly nonFirstSibling?: PaintState;
}

export const TOOLBAR_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "row",
    align: "center",
    minWidth: { unit: "px", value: 0 },
    minHeight: { unit: "px", value: 30 },
    gap: 4,
    padding: { top: 4, right: 6, bottom: 4, left: 6 },
    overflowX: "hidden",
    overflowY: "hidden",
  },
  paint: {
    borderBottom: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.3 } },
    background: { token: "accent", opacity: 0.04 },
  },
} as const satisfies WidgetRecipeDefaults;

export const TOOL_BUTTON_DEFAULTS = {
  washStates: true,
  layout: {
    boxSizing: "border-box",
    mode: "row",
    inline: true,
    align: "center",
    justify: "center",
    grow: 0,
    shrink: 0,
    minWidth: { unit: "px", value: 0 },
    gap: 6,
    padding: { top: 3, right: 10, bottom: 3, left: 10 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.4 } },
    radius: 0,
    background: { token: "button" },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: {
      family: "ui",
      align: "center",
      size: 14,
      letterSpacing: 0.04,
      lineHeight: { unit: "px", value: 14 },
    },
    cursor: "pointer",
    states: {
      hover: { background: { token: "accent", opacity: 0.12 } },
      pressed: { background: { token: "accent", opacity: 0.2 } },
    },
  },
  semanticPressed: LATCHED_LOOK,
  disabled: { opacity: 0.4, cursor: "default", pointerEvents: "auto" },
  menuOpen: LATCHED_LOOK,
  disabledDirectIcon: {
    // Keep the borderless icon face clear while dimming its glyph.
    background: { rgb: [0, 0, 0], opacity: 0 },
    linearGradient: undefined,
    repeatingLinearGradient: undefined,
    radialGradient: undefined,
    overlay: undefined,
  },
} as const satisfies WidgetRecipeDefaults;

/** The caret an icon-only tool button draws when pressing it opens a menu
 *  (`semantics.hasPopup`): the `menu-caret` sprite at its native pixel size,
 *  in the bottom-right corner of the button's padding box (inside its
 *  border), in the button's own colour. On the 24×22 icon face that corner is
 *  clear of the centred 14px icon. Both renderers draw it from these numbers;
 *  the widget never does. */
export const MENU_CARET = {
  icon: "menu-caret",
  width: 5,
  height: 3,
  right: 0,
  bottom: 0,
} as const;

/** The caret a LABELED menu button that picks a value draws after its label
 *  (`paint.menuCaret: "trailing"` — Wrench's "Run: Form1" startup picker):
 *  the same sprite, vertically centred, `right` px inside the border, in the
 *  padding the widget reserves (`padRight`). */
export const MENU_CARET_TRAILING = {
  icon: MENU_CARET.icon,
  width: MENU_CARET.width,
  height: MENU_CARET.height,
  right: 7,
  padRight: 20,
} as const;

/** Whether a node is an icon-only tool button that opens a menu — the case
 *  that draws `MENU_CARET`. A labeled menu button (a menubar item) draws no
 *  caret: like a Win32 menubar item, its label is the affordance. Neither
 *  does one marked `menuCaret: "none"` (a ⋯, whose glyph says "menu"). */
export function drawsMenuCaret(
  recipe: string | undefined,
  hasPopup: string | undefined,
  directIconChild: boolean,
  menuCaret?: "trailing" | "none",
): boolean {
  return recipe === "tool-button" && hasPopup === "menu" && directIconChild && menuCaret !== "none";
}

export const TINT_BUTTON_DEFAULTS = {
  washStates: true,
  layout: {
    boxSizing: "border-box",
    align: "center",
    justify: "center",
    minWidth: { unit: "px", value: 0 },
    padding: { top: 4, right: 12, bottom: 4, left: 12 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.35 } },
    radius: 0,
    background: { token: "accent", opacity: 0.08 },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: { align: "center", size: 13, letterSpacing: 0.05, lineHeight: "normal" },
    cursor: "pointer",
    states: {
      hover: { background: { token: "accent", opacity: 0.18 } },
      pressed: { background: { token: "accent", opacity: 0.18 } },
    },
  },
  disabled: { opacity: 0.4, cursor: "not-allowed", pointerEvents: "auto" },
} as const satisfies WidgetRecipeDefaults;

export const GHOST_BUTTON_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    align: "center",
    justify: "center",
    minWidth: { unit: "px", value: 0 },
    padding: { top: 3, right: 12, bottom: 3, left: 12 },
  },
  paint: {
    border: {
      width: 1,
      pattern: "solid",
      color: { rgb: [0, 0, 0], opacity: 0 },
    },
    radius: 0,
    background: { rgb: [0, 0, 0], opacity: 0 },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: {
      align: "center",
      size: 14,
      letterSpacing: 0.05,
      lineHeight: { unit: "px", value: 18 },
    },
    cursor: "pointer",
  },
  disabled: { opacity: 0.45 },
} as const satisfies WidgetRecipeDefaults;

const DATA_TABLE_HEADER_OVERLAY = {
  angleDegrees: 180,
  stops: [
    { color: { token: "accent", opacity: 0.12 } },
    { color: { token: "accent", opacity: 0.12 } },
  ],
} as const;

const DATA_TABLE_HEADER_HOVER_OVERLAY = {
  angleDegrees: 180,
  stops: [
    { color: { token: "accent", opacity: 0.22 } },
    { color: { token: "accent", opacity: 0.22 } },
  ],
} as const;

export const STATUS_BAR_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "row",
    align: "center",
    minHeight: { unit: "px", value: 26 },
    padding: { top: 4, right: 10, bottom: 4, left: 10 },
  },
  paint: {
    borderTop: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.3 } },
    background: { token: "accent", opacity: 0.06 },
    foreground: { token: "foreground", opacity: 0.5 },
    typography: { size: 14, nowrap: true },
  },
} as const satisfies WidgetRecipeDefaults;

export const DATA_TABLE_HEADER_DEFAULTS = {
  layout: {},
  paint: {
    background: { token: "window" },
    linearGradient: DATA_TABLE_HEADER_OVERLAY,
  },
} as const satisfies WidgetRecipeDefaults;

export const DATA_TABLE_HEADER_SORTABLE_DEFAULTS = {
  layout: {},
  paint: {
    ...DATA_TABLE_HEADER_DEFAULTS.paint,
    states: { hover: { linearGradient: DATA_TABLE_HEADER_HOVER_OVERLAY } },
  },
  disabledHover: { linearGradient: DATA_TABLE_HEADER_HOVER_OVERLAY },
} as const satisfies WidgetRecipeDefaults;

export const SEGMENTED_BAR_DEFAULTS = {
  layout: { boxSizing: "border-box", mode: "row", align: "center", justify: "center" },
  paint: {
    borderBottom: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.25 } },
  },
} as const satisfies WidgetRecipeDefaults;

export const SEGMENTED_ITEM_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "block",
    minWidth: { unit: "px", value: 0 },
    padding: { top: 5, right: 14, bottom: 5, left: 14 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { rgb: [0, 0, 0], opacity: 0 } },
    radius: 0,
    background: { rgb: [0, 0, 0], opacity: 0 },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: {
      align: "center",
      size: 14,
      letterSpacing: 0.05,
      lineHeight: { unit: "px", value: 18 },
    },
    cursor: "pointer",
  },
  semanticPressed: { background: { token: "accent", opacity: 0.45 } },
  disabled: { opacity: 0.45 },
} as const satisfies WidgetRecipeDefaults;

export const SEGMENTED_PILL_BAR_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "row",
    align: "stretch",
    gap: 0,
    overflowX: "hidden",
    overflowY: "hidden",
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "foreground", opacity: 0.35 } },
    radius: 3,
  },
} as const satisfies WidgetRecipeDefaults;

export const SEGMENTED_PILL_ITEM_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "block",
    grow: 1,
    shrink: 1,
    basis: { unit: "px", value: 0 },
    minWidth: { unit: "px", value: 0 },
    padding: { top: 2, right: 0, bottom: 2, left: 0 },
  },
  paint: {
    borderRight: { width: 1, pattern: "solid", color: { token: "foreground", opacity: 0.35 } },
    radius: 0,
    background: { rgb: [0, 0, 0], opacity: 0 },
    foreground: { token: "foreground", opacity: 0.7 },
    typography: { align: "center", size: 13, letterSpacing: 0.05, lineHeight: 1.2 },
    cursor: "pointer",
    states: { hover: { background: { token: "foreground", opacity: 0.1 } } },
  },
  semanticPressed: {
    background: { token: "accent", opacity: 0.85 },
    foreground: { token: "window" },
  },
  disabled: { opacity: 0.45 },
  disabledHover: { background: { token: "foreground", opacity: 0.1 } },
  lastSibling: {
    borderRight: { width: 0, pattern: "solid", color: { token: "foreground", opacity: 0.35 } },
  },
} as const satisfies WidgetRecipeDefaults;

export const TABS_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "row",
    wrap: false,
    gap: 2,
    padding: { top: 4, right: 6, bottom: 0, left: 6 },
    overflowX: "auto",
    overflowY: "hidden",
  },
  paint: {
    borderBottom: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.4 } },
    background: { token: "accent", opacity: 0.08 },
    scrollbar: "thin",
  },
} as const satisfies WidgetRecipeDefaults;

export const TAB_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "row",
    inline: true,
    align: "center",
    grow: 0,
    shrink: 0,
    basis: { unit: "auto" },
    gap: 6,
    margin: { top: 0, right: 0, bottom: -1, left: 0 },
    padding: { top: 4, right: 14, bottom: 5, left: 14 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.3 } },
    borderBottom: { width: 0, pattern: "solid", color: { token: "accent", opacity: 0.3 } },
    radius: 0,
    outline: "none",
    background: { token: "accent", opacity: 0.04 },
    foreground: { token: "foreground", opacity: 0.65 },
    typography: { family: "ui", align: "center", size: 14, nowrap: true },
    cursor: "pointer",
    states: {
      hover: { foreground: { token: "foreground", opacity: 0.9 } },
      focus: { focusRing: "inside" },
    },
  },
  semanticSelected: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.65 } },
    borderBottom: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.16 } },
    background: { token: "accent", opacity: 0.16 },
    foreground: { token: "foreground", opacity: 0.95 },
    weight: 600,
  },
  // A disabled tab (a disabled strip's) dims, like a segment.
  disabled: { opacity: 0.45 },
  disabledHover: { foreground: { token: "foreground", opacity: 0.9 } },
} as const satisfies WidgetRecipeDefaults;

export const TABS_SUBTLE_DEFAULTS = {
  layout: { ...TABS_DEFAULTS.layout, padding: { top: 3, right: 6, bottom: 0, left: 6 } },
  paint: {
    ...TABS_DEFAULTS.paint,
    borderBottom: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.3 } },
    background: { rgb: [0, 0, 0], opacity: 0 },
  },
} as const satisfies WidgetRecipeDefaults;

export const TAB_SUBTLE_DEFAULTS = {
  layout: { ...TAB_DEFAULTS.layout, padding: { top: 2, right: 10, bottom: 3, left: 10 } },
  paint: {
    ...TAB_DEFAULTS.paint,
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.25 } },
    background: { token: "accent", opacity: 0.03 },
    foreground: { token: "foreground", opacity: 0.6 },
    typography: { family: "ui", align: "center", size: 13, nowrap: true },
  },
  semanticSelected: {
    ...TAB_DEFAULTS.semanticSelected,
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.5 } },
    borderBottom: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.12 } },
    background: { token: "accent", opacity: 0.12 },
  },
  // A disabled tab (a disabled strip's) dims, like a segment.
  disabled: { opacity: 0.45 },
  disabledHover: { foreground: { token: "foreground", opacity: 0.9 } },
} as const satisfies WidgetRecipeDefaults;

// Connected tabs: the classic tab control. The strip draws the frame's top
// rule; the selected tab shares the panel's background and overhangs that
// rule by one pixel, so the line breaks under it and tab and panel read as one
// frame. Unselected tabs sit two pixels lower, on the rule. The panel
// (`tab-panel`) draws the other three sides. There is no scroll container:
// scrolling would clip the overhang, so tabs shrink (their labels ellipsize)
// when the strip runs out of room.
const CONNECTED_TAB_RULE = {
  width: 1,
  pattern: "solid",
  color: { token: "accent", opacity: 0.4 },
} as const;

export const TABS_CONNECTED_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "row",
    wrap: false,
    align: "end",
    gap: 2,
    padding: { top: 2, right: 0, bottom: 0, left: 0 },
  },
  paint: {
    borderBottom: CONNECTED_TAB_RULE,
    background: { rgb: [0, 0, 0], opacity: 0 },
  },
} as const satisfies WidgetRecipeDefaults;

export const TAB_CONNECTED_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "row",
    inline: true,
    align: "center",
    grow: 0,
    shrink: 1,
    basis: { unit: "auto" },
    minWidth: { unit: "px", value: 40 },
    gap: 6,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    padding: { top: 3, right: 12, bottom: 4, left: 12 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.3 } },
    borderBottom: { width: 0, pattern: "solid", color: { token: "accent", opacity: 0.3 } },
    radius: { topLeft: 2, topRight: 2, bottomRight: 0, bottomLeft: 0 },
    outline: "none",
    background: { token: "accent", opacity: 0.06 },
    foreground: { token: "foreground", opacity: 0.65 },
    typography: { family: "ui", align: "center", size: 14, nowrap: true },
    cursor: "pointer",
    states: {
      hover: {
        background: { token: "accent", opacity: 0.12 },
        foreground: { token: "foreground", opacity: 0.9 },
      },
      focus: { focusRing: "inside" },
    },
  },
  semanticSelected: {
    border: CONNECTED_TAB_RULE,
    // The panel's own colour, so the bottom edge erases the strip's rule.
    borderBottom: { width: 1, pattern: "solid", color: { token: "window" } },
    background: { token: "window" },
    foreground: { token: "foreground", opacity: 0.95 },
  },
  // Two pixels taller on top, and one pixel down over the rule; the extra
  // padding keeps the label on the same baseline as its neighbours'.
  semanticSelectedLayout: {
    margin: { top: 0, right: 0, bottom: -1, left: 0 },
    padding: { top: 5, right: 12, bottom: 4, left: 12 },
  },
  disabledHover: { foreground: { token: "foreground", opacity: 0.9 } },
} as const satisfies WidgetRecipeDefaults;

export const TAB_PANEL_DEFAULTS = {
  layout: { boxSizing: "border-box" },
  paint: {
    borderTop: { width: 0, pattern: "solid", color: CONNECTED_TAB_RULE.color },
    borderRight: CONNECTED_TAB_RULE,
    borderBottom: CONNECTED_TAB_RULE,
    borderLeft: CONNECTED_TAB_RULE,
    background: { token: "window" },
  },
} as const satisfies WidgetRecipeDefaults;

// The same framed tab control with its strip below the page. The selected
// tab covers the page's top rule and opens into the page above it.
export const TABS_CONNECTED_BOTTOM_DEFAULTS = {
  layout: {
    ...TABS_CONNECTED_DEFAULTS.layout,
    align: "start",
    padding: { top: 0, right: 0, bottom: 2, left: 0 },
  },
  paint: {
    borderTop: CONNECTED_TAB_RULE,
    background: TABS_CONNECTED_DEFAULTS.paint.background,
  },
} as const satisfies WidgetRecipeDefaults;

export const TAB_CONNECTED_BOTTOM_DEFAULTS = {
  ...TAB_CONNECTED_DEFAULTS,
  layout: {
    ...TAB_CONNECTED_DEFAULTS.layout,
    padding: { top: 4, right: 12, bottom: 3, left: 12 },
  },
  paint: {
    ...TAB_CONNECTED_DEFAULTS.paint,
    borderTop: { width: 0, pattern: "solid", color: CONNECTED_TAB_RULE.color },
    borderBottom: CONNECTED_TAB_RULE,
    radius: { topLeft: 0, topRight: 0, bottomRight: 2, bottomLeft: 2 },
  },
  semanticSelected: {
    ...TAB_CONNECTED_DEFAULTS.semanticSelected,
    borderTop: { width: 1, pattern: "solid", color: { token: "window" } },
    borderBottom: CONNECTED_TAB_RULE,
  },
  semanticSelectedLayout: {
    margin: { top: -1, right: 0, bottom: 0, left: 0 },
    padding: { top: 4, right: 12, bottom: 5, left: 12 },
  },
} as const satisfies WidgetRecipeDefaults;

export const TAB_PANEL_BOTTOM_DEFAULTS = {
  layout: TAB_PANEL_DEFAULTS.layout,
  paint: {
    ...TAB_PANEL_DEFAULTS.paint,
    borderTop: CONNECTED_TAB_RULE,
    borderBottom: { width: 0, pattern: "solid", color: CONNECTED_TAB_RULE.color },
  },
} as const satisfies WidgetRecipeDefaults;

const FIELD_BORDER = {
  width: 1,
  pattern: "solid",
  color: { token: "accent", opacity: 0.4 },
} as const;
/** A disabled text field: dimmed, and the not-allowed cursor. */
const FIELD_DISABLED = { opacity: 0.55, cursor: "not-allowed" } as const satisfies PaintState;

/** Phone mode (the browser shell's mobile layout): standard interactive
 *  controls sized for a fingertip. Both DOM and Skia consume these values. */
export const MOBILE_CONTROL_DEFAULTS = {
  field: {
    layout: {
      padding: { top: 10, right: 12, bottom: 10, left: 12 },
      minHeight: { unit: "px", value: 44 },
    },
    paint: { typography: { size: 18 } },
  },
  textArea: { layout: { minHeight: { unit: "px", value: 88 } }, paint: {} },
  dialogButton: {
    layout: {
      padding: { top: 12, right: 18, bottom: 12, left: 18 },
      minHeight: { unit: "px", value: 48 },
    },
    paint: { typography: { size: 16 } },
  },
  button: {
    layout: {
      padding: { top: 8, right: 16, bottom: 8, left: 16 },
      minHeight: { unit: "px", value: 40 },
    },
    paint: {},
  },
  toolButton: {
    layout: {
      padding: { top: 6, right: 10, bottom: 6, left: 10 },
      minWidth: { unit: "px", value: 36 },
      minHeight: { unit: "px", value: 36 },
    },
    paint: {},
  },
  select: {
    layout: {
      padding: { top: 10, right: 26, bottom: 10, left: 12 },
      minHeight: { unit: "px", value: 44 },
    },
    paint: { typography: { size: 16 } },
  },
  tab: {
    layout: {
      padding: { top: 8, right: 14, bottom: 8, left: 14 },
      minHeight: { unit: "px", value: 38 },
    },
    paint: {},
  },
  segmentedItem: {
    layout: {
      padding: { top: 8, right: 14, bottom: 8, left: 14 },
      minHeight: { unit: "px", value: 38 },
    },
    paint: {},
  },
  checkControl: {
    layout: {
      minHeight: { unit: "px", value: CHECK_CONTROL_DEFAULTS.mobile.rowMinHeight },
      gap: CHECK_CONTROL_DEFAULTS.mobile.gap,
    },
    paint: {},
  },
  listRow: {
    layout: {
      padding: { top: 10, right: 12, bottom: 10, left: 12 },
      minHeight: { unit: "px", value: 44 },
    },
    paint: {},
  },
} as const satisfies Record<string, { layout: LayoutState; paint: PaintState }>;

function hasAuthoredPadding(layout: LayoutState): boolean {
  return (
    layout.padding !== undefined ||
    layout.paddingTop !== undefined ||
    layout.paddingRight !== undefined ||
    layout.paddingBottom !== undefined ||
    layout.paddingLeft !== undefined
  );
}

function hasAuthoredVerticalPadding(layout: LayoutState): boolean {
  return (
    layout.padding !== undefined ||
    layout.paddingTop !== undefined ||
    layout.paddingBottom !== undefined
  );
}

/** Apply phone touch-target defaults after recipe resolution. Authored values
 *  always keep precedence, including explicit dimensions, padding, or typography. */
export function phoneControlStyle(
  kind: WidgetKind,
  resolved: { layout: LayoutState; paint: PaintState },
  authored: { layout: LayoutState; paint: PaintState },
  options?: { readonly compoundCheckControl?: boolean },
): { layout: LayoutState; paint: PaintState } {
  if (kind === "text-field" || kind === "text-area") {
    return phoneTextControlStyle(kind, resolved, authored);
  }
  if ((kind === "checkbox" || kind === "radio") && options?.compoundCheckControl) {
    const check = MOBILE_CONTROL_DEFAULTS.checkControl;
    const minHeight =
      authored.layout.minHeight !== undefined || authored.layout.height !== undefined
        ? resolved.layout.minHeight
        : check.layout.minHeight;
    const gap =
      authored.layout.gap === undefined || authored.layout.gap === CHECK_CONTROL_DEFAULTS.gap
        ? check.layout.gap
        : resolved.layout.gap;
    return {
      layout: {
        ...resolved.layout,
        align: authored.layout.align ?? "center",
        minHeight,
        gap,
      },
      paint: resolved.paint,
    };
  }
  const recipe = authored.paint.recipe ?? resolved.paint.recipe;
  if (!recipe) return resolved;

  const hasExplicitHeight =
    authored.layout.minHeight !== undefined || authored.layout.height !== undefined;
  const hasExplicitWidth =
    authored.layout.minWidth !== undefined || authored.layout.width !== undefined;

  if (recipe === "button" || recipe === "tint-button" || recipe === "ghost-button") {
    const button = MOBILE_CONTROL_DEFAULTS.button;
    return {
      layout: {
        ...resolved.layout,
        padding: hasAuthoredPadding(authored.layout)
          ? resolved.layout.padding
          : button.layout.padding,
        minHeight: hasExplicitHeight ? resolved.layout.minHeight : button.layout.minHeight,
      },
      paint: resolved.paint,
    };
  }
  if (recipe === "tool-button") {
    const tool = MOBILE_CONTROL_DEFAULTS.toolButton;
    return {
      layout: {
        ...resolved.layout,
        padding: hasAuthoredPadding(authored.layout)
          ? resolved.layout.padding
          : tool.layout.padding,
        minWidth: hasExplicitWidth ? resolved.layout.minWidth : tool.layout.minWidth,
        minHeight: hasExplicitHeight ? resolved.layout.minHeight : tool.layout.minHeight,
      },
      paint: resolved.paint,
    };
  }
  if (recipe === "select") {
    const select = MOBILE_CONTROL_DEFAULTS.select;
    return {
      layout: {
        ...resolved.layout,
        // Select's constructor authors `padR(3)` for its trailing caret icon, so
        // preserve explicit vertical/left padding while letting phone padding
        // lift unauthored sides.
        padding: hasAuthoredVerticalPadding(authored.layout)
          ? resolved.layout.padding
          : select.layout.padding,
        minHeight: hasExplicitHeight ? resolved.layout.minHeight : select.layout.minHeight,
      },
      paint: {
        ...resolved.paint,
        typography: {
          ...resolved.paint.typography,
          size: authored.paint.typography?.size ?? select.paint.typography.size,
        },
      },
    };
  }
  if (
    recipe === "tab" ||
    recipe === "tab-subtle" ||
    recipe === "tab-connected" ||
    recipe === "tab-connected-bottom"
  ) {
    const tab = MOBILE_CONTROL_DEFAULTS.tab;
    const connected = recipe === "tab-connected" || recipe === "tab-connected-bottom";
    return {
      layout: {
        ...resolved.layout,
        // Connected tabs encode a +2px selected overhang via semanticSelectedLayout
        // padding; keep that geometry intact and lift via minHeight.
        padding:
          connected || hasAuthoredPadding(authored.layout)
            ? resolved.layout.padding
            : tab.layout.padding,
        minHeight: hasExplicitHeight ? resolved.layout.minHeight : tab.layout.minHeight,
      },
      paint: resolved.paint,
    };
  }
  if (recipe === "segmented-item" || recipe === "segmented-pill-item") {
    const seg = MOBILE_CONTROL_DEFAULTS.segmentedItem;
    const pill = recipe === "segmented-pill-item";
    return {
      layout: {
        ...resolved.layout,
        padding:
          pill || hasAuthoredPadding(authored.layout)
            ? resolved.layout.padding
            : seg.layout.padding,
        minHeight: hasExplicitHeight ? resolved.layout.minHeight : seg.layout.minHeight,
      },
      paint: resolved.paint,
    };
  }
  if (recipe === "list-row") {
    const row = MOBILE_CONTROL_DEFAULTS.listRow;
    // Plain rows (ListViewRow.plain()) explicitly zero paddingTop/Bottom to
    // hug transcript lines; leave them compact.
    if (authored.layout.paddingTop === 0 && authored.layout.paddingBottom === 0) return resolved;
    return {
      layout: {
        ...resolved.layout,
        padding: hasAuthoredPadding(authored.layout) ? resolved.layout.padding : row.layout.padding,
        minHeight: hasExplicitHeight ? resolved.layout.minHeight : row.layout.minHeight,
      },
      paint: resolved.paint,
    };
  }
  return resolved;
}

/** Apply phone field defaults after recipe resolution. Authored values keep
 * precedence, including a caller's explicit typography or padding. */
export function phoneTextControlStyle(
  kind: "text-field" | "text-area",
  resolved: { layout: LayoutState; paint: PaintState },
  authored: { layout: LayoutState; paint: PaintState },
): { layout: LayoutState; paint: PaintState } {
  const field = MOBILE_CONTROL_DEFAULTS.field;
  const area = kind === "text-area" ? MOBILE_CONTROL_DEFAULTS.textArea : undefined;
  return {
    layout: {
      ...resolved.layout,
      padding: authored.layout.padding ?? field.layout.padding,
      minHeight: authored.layout.minHeight ?? area?.layout.minHeight ?? field.layout.minHeight,
    },
    paint: {
      ...resolved.paint,
      typography: {
        ...resolved.paint.typography,
        size: authored.paint.typography?.size ?? field.paint.typography.size,
      },
    },
  };
}

/** An empty text field's hint (its placeholder). */
export const FIELD_PLACEHOLDER = {
  token: "foreground",
  opacity: 0.4,
} as const satisfies ThemeColor;

/** A one-line text field (`Input`). */
export const INPUT_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    minWidth: { unit: "px", value: 0 },
    height: { unit: "px", value: 26 },
    padding: { top: 4, right: 8, bottom: 4, left: 8 },
  },
  paint: {
    border: FIELD_BORDER,
    radius: 0,
    background: { token: "input" },
    foreground: { token: "foreground", opacity: 1 },
    typography: { family: "ui", size: 16, letterSpacing: 0.03 },
    outline: "none",
  },
  focused: { focusRing: "inside" },
  disabled: FIELD_DISABLED,
} as const satisfies WidgetRecipeDefaults;

/** A multi-line text field (`TextArea`): the field's frame, a full-width
 *  box of its own height, smaller text and an inset ring while focused. */
export const TEXT_AREA_DEFAULTS = {
  layout: {
    ...INPUT_DEFAULTS.layout,
    width: { unit: "percent", value: 100 },
    height: { unit: "auto" },
    padding: { top: 4, right: 6, bottom: 4, left: 6 },
  },
  paint: {
    ...INPUT_DEFAULTS.paint,
    foreground: { token: "foreground", opacity: 0.9 },
    typography: { family: "ui", size: 14, letterSpacing: 0.03 },
  },
  focused: { focusRing: "inside" },
  disabled: FIELD_DISABLED,
} as const satisfies WidgetRecipeDefaults;

/** A bare text field or area (`bare-input`): the plain form-control frame,
 *  ringed while focused and dimmed disabled. A caller that wants no frame
 *  (SearchField) clears it explicitly. */
export const BARE_FIELD_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    padding: { top: 4, right: 6, bottom: 4, left: 6 },
  },
  paint: {
    border: FIELD_BORDER,
    background: { token: "input" },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: { family: "ui", size: 14, letterSpacing: 0.03 },
  },
  focused: { focusRing: "inside" },
  disabled: FIELD_DISABLED,
} as const satisfies WidgetRecipeDefaults;

/** A drop-down list's button (`Select`); the caret is its own child. */
export const SELECT_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "block",
    inline: true,
    minWidth: { unit: "px", value: 0 },
    padding: { top: 4, right: 22, bottom: 4, left: 6 },
  },
  paint: {
    border: FIELD_BORDER,
    radius: 0,
    background: { token: "input" },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: {
      family: "ui",
      size: 14,
      letterSpacing: 0.03,
      lineHeight: { unit: "px", value: 18 },
    },
    outline: "none",
    cursor: "pointer",
    selectableText: false,
    states: { hover: { background: { token: "accent", opacity: 0.05 } } },
  },
  focusWithin: { focusRing: "inside" },
} as const satisfies WidgetRecipeDefaults;

/** The floating list a drop-down opens. */
export const LISTBOX_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "column",
    minWidth: { unit: "px", value: 120 },
    maxHeight: { unit: "px", value: 360 },
    overflowY: "auto",
    padding: { top: 2, right: 0, bottom: 2, left: 0 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.55 } },
    background: { token: "window" },
    foreground: { token: "foreground", opacity: 1 },
    shadows: [
      { offsetX: 2, offsetY: 2, blur: 0, spread: 0, color: { token: "accent", opacity: 0.2 } },
    ],
    typography: { family: "ui", size: 14 },
    pointerEvents: "auto",
  },
} as const satisfies WidgetRecipeDefaults;

export const LINK_DEFAULTS = {
  layout: {},
  paint: { foreground: { token: "inherit" } },
} as const satisfies WidgetRecipeDefaults;

export const WINDOW_DEFAULTS = {
  layout: { boxSizing: "border-box" },
  paint: {},
} as const satisfies WidgetRecipeDefaults;

export const LIST_ROW_DEFAULTS = WINDOW_DEFAULTS;

/** The taskbar's Start button: its own wash, held while the menu is open. */
export const TASKBAR_START_DEFAULTS = {
  layout: {},
  paint: {
    background: { token: "start" },
    states: {
      hover: { background: { token: "accent", opacity: 0.12 } },
      pressed: { background: { token: "accent", opacity: 0.18 } },
    },
  },
  semanticPressed: { background: { token: "accent", opacity: 0.18 } },
} as const satisfies WidgetRecipeDefaults;

/** A Throbber: its glyph turns while it is busy or pointed at
 *  (`THROBBER_SPIN`); the box itself only shows it can be clicked. */
export const THROBBER_DEFAULTS = {
  layout: {},
  paint: { states: { hover: { cursor: "pointer" } } },
} as const satisfies WidgetRecipeDefaults;

/** The Throbber glyph's turn: a globe seen from slightly above. */
export const THROBBER_SPIN = {
  busyMs: 1600,
  hoverMs: 900,
  perspective: 80,
  tiltXDegrees: -12,
} as const;

/** A paper window's sheet (a sticky note): its paper and ink. */
export const PAPER_WINDOW_DEFAULTS = {
  layout: { boxSizing: "border-box" },
  paint: { background: { token: "paper" }, foreground: { token: "ink" } },
} as const satisfies WidgetRecipeDefaults;

/** A note pad (`TextArea.ruledNote()`): handwriting on the paper, a ruled
 *  line under every line of text. */
export const RULED_NOTE_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    minWidth: { unit: "px", value: 0 },
    padding: { top: 8, right: 12, bottom: 8, left: 12 },
    resize: "none",
  },
  paint: {
    border: { width: 0, pattern: "solid", color: { rgb: [0, 0, 0], opacity: 0 } },
    background: { token: "paper" },
    ruledLines: { color: { token: "paperLine" }, offset: 8 },
    foreground: { token: "inherit" },
    typography: { family: "handwriting", size: 16, lineHeight: 1.5 },
    outline: "none",
  },
} as const satisfies WidgetRecipeDefaults;

/** The note over an empty list (`Box("empty-state")`): centred, quiet. */
export const EMPTY_STATE_DEFAULTS = {
  layout: {
    position: "absolute",
    inset: { top: 0, right: 0, bottom: 0, left: 0 },
    boxSizing: "border-box",
    mode: "column",
    align: "center",
    justify: "center",
    padding: { top: 20, right: 20, bottom: 20, left: 20 },
  },
  paint: {
    foreground: { token: "foreground", opacity: 0.5 },
    typography: { align: "center", italic: true },
    pointerEvents: "none",
  },
} as const satisfies WidgetRecipeDefaults;

/** An icon grid: tiles packed from the top-left on the desktop's faint
 *  10px cell grid. */
export const ICON_GRID_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    contentAlign: "start",
    justify: "start",
    overflowX: "auto",
    overflowY: "auto",
  },
  paint: { gridLines: { color: { token: "accent", opacity: 0.02 }, spacing: 10 } },
} as const satisfies WidgetRecipeDefaults;

/** One icon-grid tile: its glyph over its name, selected with a wash and a
 *  dashed ring. */
export const ICON_GRID_TILE_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "column",
    align: "center",
    justify: "start",
    minWidth: { unit: "px", value: 0 },
    padding: { top: 6, right: 4, bottom: 6, left: 4 },
  },
  paint: {
    foreground: { token: "foreground", opacity: 0.85 },
    typography: { align: "center" },
    cursor: "pointer",
    // touch-action: the page's `manipulation` (base-styles.ts) already
    // applies to every tile through its ancestors.
    selectableText: false,
  },
  semanticSelected: {
    background: { token: "accent", opacity: 0.18 },
    outline: { width: 1, pattern: "dashed", color: { token: "accent", opacity: 0.55 }, offset: 0 },
  },
  fileDropActive: {
    background: { token: "accent", opacity: 0.28 },
    outline: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.85 }, offset: 0 },
  },
} as const satisfies WidgetRecipeDefaults;

/** Any drop target an accepted file drag is over: an inset accent ring. A
 *  recipe's own base paint wins over it; its `fileDropActive` refines it. */
export const FILE_DROP_ACTIVE = {
  outline: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.85 }, offset: -1 },
} as const satisfies PaintRefinementState;

/** Every recipe's typed defaults. A recipe absent here only names structure
 *  (`plain`, `bare-input`, `desktop-icon`, `scroll-region`) or has a painter
 *  of its own (`progress`). */
export const RECIPE_DEFAULTS: Partial<Record<PaintRecipe, WidgetRecipeDefaults>> = {
  toolbar: TOOLBAR_DEFAULTS,
  button: BUTTON_DEFAULTS,
  "tool-button": TOOL_BUTTON_DEFAULTS,
  "tint-button": TINT_BUTTON_DEFAULTS,
  "ghost-button": GHOST_BUTTON_DEFAULTS,
  "status-bar": STATUS_BAR_DEFAULTS,
  "data-table-header": DATA_TABLE_HEADER_DEFAULTS,
  "data-table-header-sortable": DATA_TABLE_HEADER_SORTABLE_DEFAULTS,
  "segmented-bar": SEGMENTED_BAR_DEFAULTS,
  "segmented-item": SEGMENTED_ITEM_DEFAULTS,
  "segmented-pill-bar": SEGMENTED_PILL_BAR_DEFAULTS,
  "segmented-pill-item": SEGMENTED_PILL_ITEM_DEFAULTS,
  tabs: TABS_DEFAULTS,
  tab: TAB_DEFAULTS,
  "tabs-subtle": TABS_SUBTLE_DEFAULTS,
  "tab-subtle": TAB_SUBTLE_DEFAULTS,
  "tabs-connected": TABS_CONNECTED_DEFAULTS,
  "tab-connected": TAB_CONNECTED_DEFAULTS,
  "tab-panel": TAB_PANEL_DEFAULTS,
  "tabs-connected-bottom": TABS_CONNECTED_BOTTOM_DEFAULTS,
  "tab-connected-bottom": TAB_CONNECTED_BOTTOM_DEFAULTS,
  "tab-panel-bottom": TAB_PANEL_BOTTOM_DEFAULTS,
  input: INPUT_DEFAULTS,
  select: SELECT_DEFAULTS,
  listbox: LISTBOX_DEFAULTS,
  link: LINK_DEFAULTS,
  window: WINDOW_DEFAULTS,
  "list-row": LIST_ROW_DEFAULTS,
  "taskbar-start": TASKBAR_START_DEFAULTS,
  throbber: THROBBER_DEFAULTS,
  "paper-window": PAPER_WINDOW_DEFAULTS,
  "ruled-note": RULED_NOTE_DEFAULTS,
  "empty-state": EMPTY_STATE_DEFAULTS,
  "icon-grid": ICON_GRID_DEFAULTS,
  "icon-grid-tile": ICON_GRID_TILE_DEFAULTS,
};

/** The defaults a node with `recipe` starts from; a multi-line field's
 *  `input` recipe is the text area's. */
export function recipeDefaults(
  recipe: PaintRecipe | undefined,
  multiline = false,
): WidgetRecipeDefaults | undefined {
  if (recipe === undefined) return undefined;
  if (recipe === "input" && multiline) return TEXT_AREA_DEFAULTS;
  return RECIPE_DEFAULTS[recipe];
}

export interface WidgetPaintContext {
  /** The widget's kind, where its look depends on it as the DOM's element
   *  selectors make it (a text field or text area is a form control). */
  readonly kind?: string;
  readonly enabled?: boolean;
  readonly hovered?: boolean;
  readonly parentHovered?: boolean;
  readonly pressed?: boolean;
  readonly selected?: boolean;
  readonly semanticPressed?: boolean;
  readonly semanticSelected?: boolean;
  readonly directIconChild?: boolean;
  /** The node opens a menu, and it is open. */
  readonly menuOpen?: boolean;
  readonly firstSibling?: boolean;
  readonly lastSibling?: boolean;
  readonly focused?: boolean;
  readonly focusVisible?: boolean;
  readonly focusWithin?: boolean;
  /** Focus is inside the node and came by keyboard: a `focusWithin` ring
   *  shows. */
  readonly focusWithinVisible?: boolean;
  /** The focus stop around a `focusMark` node has keyboard-visible focus. */
  readonly focusMarkVisible?: boolean;
  /** An accepted file drag is over the node. */
  readonly fileDropActive?: boolean;
  /** The node is a multi-line text field (its `input` recipe differs). */
  readonly multiline?: boolean;
}

/** A widget's paint context from its retained state, where it sits among its
 *  siblings, and what its renderer observed of the pointer and focus. Both
 *  renderers build it here, so a state means the same in each. */
export function widgetPaintContext(
  kind: WidgetKind,
  state: Pick<WidgetState, "paint" | "control" | "semantics" | "interactions">,
  relations: {
    /** It is its parent's first / last child (a lone child is both). */
    readonly firstSibling: boolean;
    readonly lastSibling: boolean;
    /** An icon with a glyph is one of its direct children. */
    readonly iconChild: boolean;
  },
  interaction: WidgetPaintContext = {},
): WidgetPaintContext {
  const menuOpen = state.semantics.hasPopup === "menu" && state.semantics.expanded === true;
  // A menu button holds down while its menu is open.
  const held = state.semantics.pressed === true || menuOpen;
  return {
    ...interaction,
    kind,
    enabled: state.control.enabled,
    selected: state.semantics.selected || held,
    semanticPressed: held,
    menuOpen,
    semanticSelected: state.semantics.selected === true,
    fileDropActive: state.interactions.fileDropActive === true,
    multiline: kind === "text-area",
    firstSibling: relations.firstSibling,
    lastSibling: relations.lastSibling,
    directIconChild: state.paint.recipe === "tool-button" && relations.iconChild,
    ...PREVIEW_CONTEXT[state.paint.previewState ?? "none"],
  };
}

/** The flags a forced preview state sets, over what the renderer observed. */
const PREVIEW_CONTEXT: Record<PreviewState | "none", WidgetPaintContext> = {
  none: {},
  hover: { hovered: true },
  pressed: { hovered: true, pressed: true },
  selected: { selected: true, semanticSelected: true },
  focus: { focused: true, focusVisible: true },
};

// An explicitly cleared authored field reveals the recipe beneath it, just as
// removing an inline declaration does in the DOM renderer.
function defined<T extends object>(value: T): { -readonly [K in keyof T]: T[K] } {
  const result = {} as { -readonly [K in keyof T]: T[K] };
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const field = value[key];
    if (field !== undefined) result[key] = field;
  }
  return result;
}

const EMPTY_TYPOGRAPHY: NonNullable<PaintState["typography"]> = Object.freeze({});

/** The focus ring a kind of control wears by default, before its recipe and
 *  its program choose. A link's text is inline, so its ring goes round it. */
const DEFAULT_FOCUS_RING: Readonly<Record<string, FocusRingPlacement>> = {
  button: "inside",
  "text-field": "inside",
  "text-area": "inside",
  link: "outside",
};

/** How a kind of control with no recipe looks disabled: a check box or
 *  radio button dims as a whole, its label with it (a native box greys only
 *  itself). */
const DEFAULT_DISABLED: Readonly<Record<string, PaintState>> = {
  checkbox: { opacity: 0.45 },
  radio: { opacity: 0.45 },
};

export function resolveWidgetStyle(
  layout: LayoutState,
  paint: PaintState,
  context: WidgetPaintContext = {},
  base?: { readonly layout?: LayoutState; readonly paint?: PaintState },
): { layout: LayoutState; paint: PaintState } {
  const defaults: WidgetRecipeDefaults | undefined =
    paint.recipe === "bare-input" && (context.kind === "text-field" || context.kind === "text-area")
      ? BARE_FIELD_DEFAULTS
      : recipeDefaults(paint.recipe, context.multiline);
  if (
    !base &&
    !defaults &&
    !context.fileDropActive &&
    !context.focused &&
    !context.focusWithin &&
    !context.selected &&
    !context.hovered &&
    !context.pressed &&
    !context.parentHovered &&
    context.enabled !== false &&
    paint.focusMark === undefined
  ) {
    const resolvedLayout = defined(layout);
    const resolvedPaint = defined(paint);
    const typography = paint.typography ? defined(paint.typography) : EMPTY_TYPOGRAPHY;
    resolvedPaint.typography = typography;
    if (typography.ellipsis) {
      resolvedLayout.overflowX ??= "hidden";
      resolvedLayout.overflowY ??= "hidden";
    }
    return { layout: resolvedLayout, paint: resolvedPaint };
  }
  const resolvedLayout: LayoutState = {
    ...base?.layout,
    ...defaults?.layout,
    ...(context.semanticSelected ? defaults?.semanticSelectedLayout : undefined),
    ...defined(layout),
  };
  // The drop ring sits under the recipe: the DOM's generic rule precedes
  // the recipe rules at the same specificity.
  let resolvedPaint: PaintState = {
    ...base?.paint,
    ...(context.fileDropActive ? FILE_DROP_ACTIVE : undefined),
    ...defaults?.paint,
  };
  // The focus ring a state asked for, resolved against the final border
  // once every state is in (`focus-ring.ts`). A later explicit outline wins.
  // It shows only when focus came by keyboard (Windows 2000's keyboard
  // cues): a click focuses a control without ringing it, and the next key
  // brings the ring. A control focused from the keyboard wears it even when
  // its recipe and its program say nothing, and a focused control whose ring
  // is hidden draws "none", so none falls back to the browser's own ring.
  let ring: FocusRingPlacement | null = context.focused
    ? context.focusVisible
      ? (DEFAULT_FOCUS_RING[context.kind ?? ""] ?? "none")
      : "none"
    : null;
  const apply = (refinement: PaintRefinementState | undefined, visible = true) => {
    if (!refinement) return;
    const { weight, underline, underlineColor, focusRing, ...other } = defined(refinement);
    if (focusRing !== undefined) ring = visible ? focusRing : "none";
    else if (other.outline !== undefined) ring = null;
    resolvedPaint = {
      ...resolvedPaint,
      ...other,
      typography: {
        ...resolvedPaint.typography,
        ...(weight === undefined ? {} : { weight }),
        ...(underline === undefined ? {} : { underline }),
        ...(underlineColor === undefined ? {} : { underlineColor }),
      },
    };
    // A state that chooses a new fill replaces any wash laid over the old one.
    if (other.background !== undefined && other.overlay === undefined) {
      const { overlay: _replaced, ...rest } = resolvedPaint;
      resolvedPaint = rest;
    }
  };
  const backgroundBeforeStates = resolvedPaint.background;
  if (context.enabled !== false) {
    if (context.hovered) apply(defaults?.paint.states?.hover);
    if (context.pressed) apply(defaults?.paint.states?.pressed);
  } else {
    resolvedPaint = {
      ...resolvedPaint,
      ...(defaults?.disabled ?? DEFAULT_DISABLED[context.kind ?? ""]),
    };
    if (context.hovered) apply(defaults?.disabledHover);
  }
  if (context.semanticPressed) apply(defaults?.semanticPressed);
  if (context.semanticSelected) apply(defaults?.semanticSelected);
  if (context.fileDropActive) apply(defaults?.fileDropActive);
  if (context.focusVisible) apply(defaults?.paint.states?.focus);
  if (context.focused) apply(defaults?.focused, context.focusVisible === true);
  if (context.focusWithin) apply(defaults?.focusWithin, context.focusWithinVisible === true);
  if (context.firstSibling && defaults?.firstSibling)
    resolvedPaint = { ...resolvedPaint, ...defaults.firstSibling };
  if (context.lastSibling && defaults?.lastSibling)
    resolvedPaint = { ...resolvedPaint, ...defaults.lastSibling };
  if (context.firstSibling === false && defaults?.nonFirstSibling)
    resolvedPaint = { ...resolvedPaint, ...defaults.nonFirstSibling };
  // A recipe that washes: its state backgrounds paint over an authored
  // background (as `overlay`) instead of being outranked by it.
  if (
    defaults?.washStates &&
    paint.background !== undefined &&
    resolvedPaint.background !== backgroundBeforeStates
  ) {
    resolvedPaint = { ...resolvedPaint, overlay: resolvedPaint.background };
  }
  // Authored static values outrank recipe pseudo-classes (DOM inline styles),
  // an authored outline a recipe's focus ring included.
  if (paint.outline !== undefined) ring = null;
  else if (paint.focusMark && context.focusMarkVisible) ring = "inside";
  const typography =
    resolvedPaint.typography || paint.typography
      ? {
          ...resolvedPaint.typography,
          ...(paint.typography ? defined(paint.typography) : undefined),
        }
      : EMPTY_TYPOGRAPHY;
  resolvedPaint = {
    ...resolvedPaint,
    ...defined(paint),
    typography,
  };
  // An open menu holds its button over authored base values (the DOM's
  // important recipe rule), under authored refinements.
  if (context.menuOpen) apply(defaults?.menuOpen);
  // Authored refinements outrank authored base values. This order matches the
  // specificity and source order of the DOM renderer's refinement selectors.
  const states: NamedPaintStates = paint.states ?? {};
  if (context.parentHovered) apply(states.parentHover);
  if (context.focused) apply(states.focus, context.focusVisible === true);
  if (context.focusWithin) apply(states.focusWithin, context.focusWithinVisible === true);
  if (context.enabled !== false) {
    if (context.hovered) apply(states.hover);
    if (context.pressed) apply(states.pressed);
  }
  // The Tool Button's direct-icon disabled rule is an important background
  // shorthand. It outranks authored base/focus/parent-hover declarations and
  // clears images, while the later authored selected refinement still wins.
  if (context.enabled === false && context.directIconChild && defaults?.disabledDirectIcon) {
    resolvedPaint = { ...resolvedPaint, ...defaults.disabledDirectIcon };
  }
  if (context.selected) apply(states.selected);
  if (ring !== null)
    resolvedPaint = { ...resolvedPaint, outline: focusRingOutline(ring, resolvedPaint) };
  if (resolvedPaint.focusMark !== undefined) {
    const { focusMark: _mark, ...rest } = resolvedPaint;
    resolvedPaint = rest;
  }
  // Ellipsis clips descendants as well as the node's own text. DOM realizes
  // this contract with overflow:hidden; retain it for composed table cells too.
  if (resolvedPaint.typography?.ellipsis) {
    return {
      layout: {
        ...resolvedLayout,
        overflowX: resolvedLayout.overflowX ?? "hidden",
        overflowY: resolvedLayout.overflowY ?? "hidden",
      },
      paint: resolvedPaint,
    };
  }
  return { layout: resolvedLayout, paint: resolvedPaint };
}
