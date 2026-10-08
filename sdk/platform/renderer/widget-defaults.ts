// Semantic defaults shared by renderer implementations. DOM projects these
// values into its recipe stylesheet; raster renderers resolve the same values.
import type {
  BackgroundLayer,
  LayoutState,
  NamedPaintStates,
  PaintRecipe,
  PaintRefinementState,
  PaintState,
  RgbColor,
  ShadowState,
} from "./types.ts";

export const ICON_LAYOUT_DEFAULTS = {
  width: { unit: "em", value: 1 },
  height: { unit: "em", value: 1 },
  grow: 0,
  shrink: 0,
} as const satisfies LayoutState;

export const BUTTON_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    minWidth: { unit: "px", value: 72 },
    padding: { top: 3, right: 12, bottom: 3, left: 12 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.4 } },
    radius: 0,
    background: { token: "button" },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: {
      align: "center",
      size: 14,
      letterSpacing: 0.05,
      lineHeight: { unit: "px", value: 18 },
    },
    cursor: "pointer",
    states: {
      hover: { background: { token: "accent", opacity: 0.1 } },
      pressed: { background: { token: "accent", opacity: 0.18 } },
      focus: {
        outline: { color: { token: "accent", opacity: 1 }, width: 2, offset: -2, pattern: "solid" },
      },
    },
  },
  // Disabled controls still receive hover observations; activation is rejected by input policy.
  disabled: { opacity: 0.4, cursor: "not-allowed", pointerEvents: "auto" },
} as const satisfies { layout: LayoutState; paint: PaintState; disabled: PaintState };

/** A recipe's state refinement. Beyond an authored refinement it may swap
 *  the shadow list or the background layers (an empty list clears them). */
export interface RecipeRefinement extends PaintRefinementState {
  readonly shadows?: readonly ShadowState[];
  readonly backgroundLayers?: readonly BackgroundLayer[];
}

export interface RecipePaint extends Omit<PaintState, "states"> {
  readonly states?: {
    readonly hover?: RecipeRefinement;
    readonly pressed?: RecipeRefinement;
    /** Keyboard focus (`:focus-visible`). */
    readonly focus?: RecipeRefinement;
  };
}

export interface WidgetRecipeDefaults {
  readonly layout: LayoutState;
  readonly paint: RecipePaint;
  readonly disabled?: PaintState;
  /** Any focus, pointer or keyboard (`:focus`): a text field's ring. */
  readonly focused?: RecipeRefinement;
  /** Focus anywhere inside (`:focus-within`). */
  readonly focusWithin?: RecipeRefinement;
  readonly semanticPressed?: PaintRefinementState;
  readonly semanticSelected?: PaintRefinementState;
  /** Geometry that changes with semantic selection (a connected tab rises
   *  above its neighbours and overhangs the rule under the strip). Merged
   *  over `layout`, under the widget's authored layout. */
  readonly semanticSelectedLayout?: LayoutState;
  readonly disabledDirectIcon?: PaintState;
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
  semanticPressed: {
    background: { token: "accent", opacity: 0.22 },
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.7 } },
  },
  disabled: { opacity: 0.4, cursor: "default", pointerEvents: "auto" },
  disabledDirectIcon: {
    background: { token: "button" },
    linearGradient: undefined,
    repeatingLinearGradient: undefined,
    radialGradient: undefined,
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
  layout: {
    boxSizing: "border-box",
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
  layout: { boxSizing: "border-box", mode: "row", align: "stretch", gap: 1 },
  paint: {},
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
    border: { width: 1, pattern: "solid", color: { token: "foreground", opacity: 0.2 } },
    radius: 0,
    background: { rgb: [0, 0, 0], opacity: 0 },
    foreground: { token: "foreground", opacity: 0.7 },
    typography: { align: "center", size: 13, letterSpacing: 0.05, lineHeight: 1.2 },
    cursor: "pointer",
    states: { hover: { background: { token: "foreground", opacity: 0.1 } } },
  },
  semanticPressed: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.85 } },
    background: { token: "accent", opacity: 0.85 },
    foreground: { token: "window" },
  },
  disabled: { opacity: 0.45 },
  disabledHover: { background: { token: "foreground", opacity: 0.1 } },
  firstSibling: { radius: { topLeft: 3, topRight: 0, bottomRight: 0, bottomLeft: 3 } },
  lastSibling: { radius: { topLeft: 0, topRight: 3, bottomRight: 3, bottomLeft: 0 } },
  nonFirstSibling: {
    borderLeft: { width: 0, pattern: "solid", color: { rgb: [0, 0, 0], opacity: 0 } },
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
      focus: {
        outline: {
          color: { token: "accent", opacity: 0.85 },
          width: 1,
          offset: -3,
          pattern: "dotted",
        },
      },
    },
  },
  semanticSelected: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.65 } },
    borderBottom: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.16 } },
    background: { token: "accent", opacity: 0.16 },
    foreground: { token: "foreground", opacity: 0.95 },
    weight: 600,
  },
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
      focus: {
        outline: {
          color: { token: "accent", opacity: 0.85 },
          width: 1,
          offset: -3,
          pattern: "dotted",
        },
      },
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

const TRANSPARENT = { rgb: [0, 0, 0], opacity: 0 } as const satisfies RgbColor;
const WHITE = (opacity: number) => ({ rgb: [255, 255, 255], opacity }) as const;
const BLACK = (opacity: number) => ({ rgb: [0, 0, 0], opacity }) as const;
const FIELD_BORDER = {
  width: 1,
  pattern: "solid",
  color: { token: "accent", opacity: 0.4 },
} as const;
const FIELD_RING = {
  width: 1,
  pattern: "solid",
  color: { token: "accent", opacity: 0.6 },
  offset: -1,
} as const;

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
  focused: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.8 } },
  },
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
  focused: { border: FIELD_BORDER, outline: FIELD_RING },
} as const satisfies WidgetRecipeDefaults;

/** A drop-down list's button (`Select`); the caret is its own child. */
export const SELECT_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "block",
    inline: true,
    position: "relative",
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
    userSelect: "none",
    states: { hover: { background: { token: "accent", opacity: 0.05 } } },
  },
  focusWithin: { outline: FIELD_RING },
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

export const SCROLL_REGION_DEFAULTS = {
  layout: { position: "relative" },
  paint: {},
} as const satisfies WidgetRecipeDefaults;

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

/** Card-table felt: two soft accent pools over a faint accent wash. Also
 *  the `felt` texture any box can ask for. */
export const FELT_PAINT = {
  backgroundLayers: [
    {
      radial: {
        shape: "circle",
        center: [30, 20],
        stops: [
          { color: { token: "accent", opacity: 0.08 } },
          { color: TRANSPARENT, position: 60 },
        ],
      },
    },
    {
      radial: {
        shape: "circle",
        center: [70, 80],
        stops: [{ color: { token: "accent", opacity: 0.1 } }, { color: TRANSPARENT, position: 55 }],
      },
    },
  ],
  background: { token: "accent", opacity: 0.05 },
} as const satisfies PaintState;

export const CARD_TABLE_SCENE_DEFAULTS = {
  layout: { boxSizing: "content-box" },
  paint: { touchAction: "none" },
} as const satisfies WidgetRecipeDefaults;

export const CARD_TABLE_FELT_DEFAULTS = {
  layout: { boxSizing: "content-box" },
  paint: { touchAction: "none", ...FELT_PAINT },
} as const satisfies WidgetRecipeDefaults;

export const CARD_PILE_DEFAULTS = {
  layout: { boxSizing: "border-box" },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.35 } },
    radius: 4,
    background: { token: "accent", opacity: 0.03 },
  },
} as const satisfies WidgetRecipeDefaults;

/** A pile that draws no frame (a trick, a hand). */
export const CARD_PILE_CLEAR_DEFAULTS = {
  layout: { boxSizing: "border-box" },
  paint: {
    border: { width: 0, pattern: "solid", color: TRANSPARENT },
    radius: 4,
    background: TRANSPARENT,
  },
} as const satisfies WidgetRecipeDefaults;

export const PLAYING_CARD_DEFAULTS = {
  layout: { boxSizing: "border-box" },
  paint: {
    border: {
      width: 1,
      pattern: "solid",
      color: {
        light: { rgb: [20, 30, 60], opacity: 0.55 },
        dark: { rgb: [220, 230, 245], opacity: 0.4 },
      },
    },
    radius: 4,
  },
} as const satisfies WidgetRecipeDefaults;

/** A card's back: an accent cross-hatch inset two pixels in the card. */
export const PLAYING_CARD_BACK_DEFAULTS = {
  layout: { position: "absolute", inset: { top: 2, right: 2, bottom: 2, left: 2 } },
  paint: {
    radius: 3,
    backgroundLayers: [
      {
        repeatingLinear: {
          angleDegrees: 45,
          stops: [
            { color: { token: "accent", opacity: 0.55 }, position: { unit: "px", value: 0 } },
            { color: { token: "accent", opacity: 0.55 }, position: { unit: "px", value: 4 } },
            { color: { token: "accent", opacity: 0.85 }, position: { unit: "px", value: 4 } },
            { color: { token: "accent", opacity: 0.85 }, position: { unit: "px", value: 8 } },
          ],
        },
      },
      {
        repeatingLinear: {
          angleDegrees: -45,
          stops: [
            { color: TRANSPARENT, position: { unit: "px", value: 0 } },
            { color: TRANSPARENT, position: { unit: "px", value: 6 } },
            { color: { token: "accent", opacity: 0.18 }, position: { unit: "px", value: 6 } },
            { color: { token: "accent", opacity: 0.18 }, position: { unit: "px", value: 12 } },
          ],
        },
      },
    ],
    background: { token: "accent", opacity: 0.6 },
  },
} as const satisfies WidgetRecipeDefaults;

export const CARD_STATUS_DEFAULTS = {
  layout: {},
  paint: { typography: { family: "ui" } },
} as const satisfies WidgetRecipeDefaults;

/** LcdDevice's egg-shaped shell: a lit plastic dome, a hard drop shadow. */
export const LCD_DEVICE_SHELL_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    mode: "column",
    align: "center",
    position: "relative",
    width: { unit: "px", value: 220 },
    gap: 14,
    padding: { top: 22, right: 18, bottom: 16, left: 18 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.5 } },
    radius: { percent: [50, 22] },
    backgroundLayers: [
      {
        radial: {
          shape: "ellipse",
          center: [30, 18],
          stops: [
            { color: WHITE(0.5), position: 0 },
            { color: TRANSPARENT, position: 55 },
          ],
        },
      },
      {
        linear: {
          angleDegrees: 180,
          stops: [
            { color: { token: "accent", opacity: 0.12 }, position: 0 },
            { color: { token: "accent", opacity: 0.04 }, position: 100 },
          ],
        },
      },
    ],
    background: { token: "window" },
    shadows: [
      { offsetX: 0, offsetY: 1, blur: 0, spread: 0, color: WHITE(0.4), inset: true },
      { offsetX: 0, offsetY: -2, blur: 0, spread: 0, color: BLACK(0.05), inset: true },
      { offsetX: 2, offsetY: 2, blur: 0, spread: 0, color: { token: "accent", opacity: 0.18 } },
    ],
  },
} as const satisfies WidgetRecipeDefaults;

export const LCD_BEZEL_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    position: "relative",
    width: { unit: "px", value: 168 },
    height: { unit: "px", value: 112 },
    overflowX: "hidden",
    overflowY: "hidden",
  },
  paint: {
    border: { width: 2, pattern: "solid", color: { token: "accent", opacity: 0.65 } },
    radius: 4,
    background: { rgb: [108, 120, 96], opacity: 1 },
    shadows: [
      { offsetX: 0, offsetY: 2, blur: 4, spread: 0, color: BLACK(0.35), inset: true },
      { offsetX: 0, offsetY: -1, blur: 0, spread: 0, color: WHITE(0.08), inset: true },
    ],
  },
} as const satisfies WidgetRecipeDefaults;

/** The LCD's backlight: a green glow, dimmer in dark mode. */
export const LCD_GLOW_DEFAULTS = {
  layout: { position: "absolute", inset: { top: 0, right: 0, bottom: 0, left: 0 } },
  paint: {
    backgroundLayers: [
      {
        radial: {
          shape: "ellipse",
          center: [50, 40],
          stops: [
            {
              color: {
                light: { rgb: [200, 215, 168], opacity: 1 },
                dark: { rgb: [170, 194, 138], opacity: 1 },
              },
              position: 0,
            },
            {
              color: {
                light: { rgb: [158, 176, 132], opacity: 1 },
                dark: { rgb: [124, 146, 104], opacity: 1 },
              },
              position: 75,
            },
            {
              color: {
                light: { rgb: [136, 154, 114], opacity: 1 },
                dark: { rgb: [100, 122, 82], opacity: 1 },
              },
              position: 100,
            },
          ],
        },
      },
    ],
  },
} as const satisfies WidgetRecipeDefaults;

const LCD_BUTTON_EDGE = {
  offsetX: 1,
  offsetY: 1,
  blur: 0,
  spread: 0,
  color: { token: "accent", opacity: 0.18 },
} as const;

/** LcdDevice's round A/B/C buttons: a lit dome that sinks a pixel when
 *  pressed. */
export const LCD_BUTTON_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    width: { unit: "px", value: 32 },
    height: { unit: "px", value: 32 },
    minWidth: { unit: "auto" },
    padding: { top: 3, right: 12, bottom: 3, left: 12 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.55 } },
    radius: { percent: [50, 50] },
    backgroundLayers: [
      {
        radial: {
          shape: "circle",
          center: [35, 30],
          stops: [
            { color: WHITE(0.45), position: 0 },
            { color: TRANSPARENT, position: 55 },
          ],
        },
      },
    ],
    background: { token: "button" },
    shadows: [
      { offsetX: 0, offsetY: 1, blur: 0, spread: 0, color: WHITE(0.35), inset: true },
      { offsetX: 0, offsetY: -1, blur: 0, spread: 0, color: BLACK(0.08), inset: true },
      LCD_BUTTON_EDGE,
    ],
    foreground: { token: "foreground", opacity: 0.85 },
    typography: { family: "ui", size: 14 },
    cursor: "pointer",
    motion: { properties: ["transform", "shadow"], durationMs: 80, easing: "ease" },
    states: {
      hover: { background: { token: "accent", opacity: 0.1 }, backgroundLayers: [] },
      pressed: {
        transform: { translateY: 1 },
        shadows: [
          { offsetX: 0, offsetY: 1, blur: 1, spread: 0, color: BLACK(0.15), inset: true },
          LCD_BUTTON_EDGE,
        ],
      },
    },
  },
} as const satisfies WidgetRecipeDefaults;

export const LCD_BRAND_DEFAULTS = {
  layout: { margin: { top: -2, right: 0, bottom: 0, left: 0 } },
  paint: {
    foreground: { token: "foreground", opacity: 0.55 },
    typography: { family: "ui", size: 11, letterSpacing: 0.2, uppercase: true },
  },
} as const satisfies WidgetRecipeDefaults;

/** Every recipe's typed defaults. A recipe absent here has none (`plain`,
 *  `bare-input`, `desktop-icon`, and those still painted from DOM CSS only). */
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
  input: INPUT_DEFAULTS,
  select: SELECT_DEFAULTS,
  listbox: LISTBOX_DEFAULTS,
  link: LINK_DEFAULTS,
  window: WINDOW_DEFAULTS,
  "list-row": LIST_ROW_DEFAULTS,
  "scroll-region": SCROLL_REGION_DEFAULTS,
  "taskbar-start": TASKBAR_START_DEFAULTS,
  throbber: THROBBER_DEFAULTS,
  "card-table-scene": CARD_TABLE_SCENE_DEFAULTS,
  "card-table-felt": CARD_TABLE_FELT_DEFAULTS,
  "card-pile": CARD_PILE_DEFAULTS,
  "card-pile-clear": CARD_PILE_CLEAR_DEFAULTS,
  "playing-card": PLAYING_CARD_DEFAULTS,
  "playing-card-back": PLAYING_CARD_BACK_DEFAULTS,
  "card-status": CARD_STATUS_DEFAULTS,
  "lcd-device-shell": LCD_DEVICE_SHELL_DEFAULTS,
  "lcd-bezel": LCD_BEZEL_DEFAULTS,
  "lcd-glow": LCD_GLOW_DEFAULTS,
  "lcd-button": LCD_BUTTON_DEFAULTS,
  "lcd-brand": LCD_BRAND_DEFAULTS,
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
  readonly enabled?: boolean;
  readonly hovered?: boolean;
  readonly parentHovered?: boolean;
  readonly pressed?: boolean;
  readonly selected?: boolean;
  readonly semanticPressed?: boolean;
  readonly semanticSelected?: boolean;
  readonly directIconChild?: boolean;
  readonly firstSibling?: boolean;
  readonly lastSibling?: boolean;
  readonly focused?: boolean;
  readonly focusVisible?: boolean;
  readonly focusWithin?: boolean;
  /** The node is a multi-line text field (its `input` recipe differs). */
  readonly multiline?: boolean;
}

// An explicitly cleared authored field reveals the recipe beneath it, just as
// removing an inline declaration does in the DOM renderer.
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, value]) => value !== undefined)) as T;
}

export function resolveWidgetStyle(
  layout: LayoutState,
  paint: PaintState,
  context: WidgetPaintContext = {},
  base?: { readonly layout?: LayoutState; readonly paint?: PaintState },
): { layout: LayoutState; paint: PaintState } {
  const defaults = recipeDefaults(paint.recipe, context.multiline);
  const resolvedLayout: LayoutState = {
    ...base?.layout,
    ...defaults?.layout,
    ...(context.semanticSelected ? defaults?.semanticSelectedLayout : undefined),
    ...defined(layout),
  };
  let resolvedPaint: PaintState = { ...base?.paint, ...defaults?.paint };
  const apply = (refinement: PaintRefinementState | undefined) => {
    if (!refinement) return;
    const { weight, underline, underlineColor, ...other } = defined(refinement);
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
  };
  if (context.enabled !== false) {
    if (context.hovered) apply(defaults?.paint.states?.hover);
    if (context.pressed) apply(defaults?.paint.states?.pressed);
  } else {
    resolvedPaint = { ...resolvedPaint, ...defaults?.disabled };
    if (context.hovered) apply(defaults?.disabledHover);
  }
  if (context.semanticPressed) apply(defaults?.semanticPressed);
  if (context.semanticSelected) apply(defaults?.semanticSelected);
  if (context.focusVisible) apply(defaults?.paint.states?.focus);
  if (context.focused) apply(defaults?.focused);
  if (context.focusWithin) apply(defaults?.focusWithin);
  if (context.firstSibling) resolvedPaint = { ...resolvedPaint, ...defaults?.firstSibling };
  if (context.lastSibling) resolvedPaint = { ...resolvedPaint, ...defaults?.lastSibling };
  if (context.firstSibling === false)
    resolvedPaint = { ...resolvedPaint, ...defaults?.nonFirstSibling };
  // Authored static values outrank recipe pseudo-classes (DOM inline styles).
  resolvedPaint = {
    ...resolvedPaint,
    ...defined(paint),
    typography: {
      ...resolvedPaint.typography,
      ...defined(paint.typography ?? {}),
    },
  };
  // Authored refinements outrank authored base values. This order matches the
  // specificity and source order of the DOM renderer's refinement selectors.
  const states: NamedPaintStates = paint.states ?? {};
  if (context.parentHovered) apply(states.parentHover);
  if (context.focused) apply(states.focus);
  if (context.focusWithin) apply(states.focusWithin);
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
  // The felt texture is the card table's felt layers.
  if (resolvedPaint.texture === "felt") {
    const { texture: _texture, ...rest } = resolvedPaint;
    resolvedPaint = { ...rest, ...FELT_PAINT };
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
