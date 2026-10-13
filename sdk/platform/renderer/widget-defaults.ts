// Semantic defaults shared by renderer implementations. DOM projects these
// values into its recipe stylesheet; raster renderers resolve the same values.
import type { LayoutState, NamedPaintStates, PaintState, PaintRefinementState } from "./types.ts";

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

interface WidgetRecipeDefaults {
  readonly layout: LayoutState;
  readonly paint: PaintState;
  readonly disabled?: PaintState;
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
    // Keep the borderless icon face clear while dimming its glyph.
    background: { rgb: [0, 0, 0], opacity: 0 },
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

/** A text field or text area as the browser paints one: the base sheet's
 *  form-control rule (`input[type=text]`, `textarea`) outranks the `input`
 *  recipe's own declarations, and applies to a bare field too (SearchField
 *  clears it explicitly). Focus draws a ring inside the border. */
export const TEXT_FIELD_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    padding: { top: 4, right: 6, bottom: 4, left: 6 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.4 } },
    background: { token: "input" },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: { family: "ui", size: 14, letterSpacing: 0.03 },
    states: {
      focusWithin: {
        outline: {
          width: 1,
          color: { token: "accent", opacity: 0.6 },
          offset: -1,
          pattern: "solid",
        },
      },
    },
  },
  disabled: { opacity: 0.55, cursor: "not-allowed" },
} as const satisfies WidgetRecipeDefaults;

/** The `input` recipe on a one-line field: the base look, and its border
 *  darkens while it has focus (`input[data-yore-recipe="input"]:focus`). */
export const INPUT_DEFAULTS = {
  ...TEXT_FIELD_DEFAULTS,
  layout: { ...TEXT_FIELD_DEFAULTS.layout, minWidth: { unit: "px", value: 0 } },
  paint: {
    ...TEXT_FIELD_DEFAULTS.paint,
    states: {
      focusWithin: {
        ...TEXT_FIELD_DEFAULTS.paint.states.focusWithin,
        border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.8 } },
      },
    },
  },
} as const satisfies WidgetRecipeDefaults;

/** The drop-down list (`Select`): the DOM recipe's frame, its right padding
 *  kept clear for the caret the widget places there, its hover wash and its
 *  focus ring. */
export const SELECT_DEFAULTS = {
  layout: {
    boxSizing: "border-box",
    minWidth: { unit: "px", value: 0 },
    padding: { top: 4, right: 22, bottom: 4, left: 6 },
  },
  paint: {
    border: { width: 1, pattern: "solid", color: { token: "accent", opacity: 0.4 } },
    radius: 0,
    background: { token: "input" },
    foreground: { token: "foreground", opacity: 0.9 },
    typography: {
      family: "ui",
      size: 14,
      letterSpacing: 0.03,
      lineHeight: { unit: "px", value: 18 },
    },
    cursor: "pointer",
    states: {
      hover: { background: { token: "accent", opacity: 0.05 } },
      focusWithin: {
        outline: {
          width: 1,
          color: { token: "accent", opacity: 0.6 },
          offset: -1,
          pattern: "solid",
        },
      },
    },
  },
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
  readonly firstSibling?: boolean;
  readonly lastSibling?: boolean;
  readonly focused?: boolean;
  readonly focusVisible?: boolean;
  readonly focusWithin?: boolean;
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
  const defaults: WidgetRecipeDefaults | undefined =
    paint.recipe === "toolbar"
      ? TOOLBAR_DEFAULTS
      : paint.recipe === "button"
        ? BUTTON_DEFAULTS
        : paint.recipe === "tool-button"
          ? TOOL_BUTTON_DEFAULTS
          : paint.recipe === "tint-button"
            ? TINT_BUTTON_DEFAULTS
            : paint.recipe === "ghost-button"
              ? GHOST_BUTTON_DEFAULTS
              : paint.recipe === "select"
                ? SELECT_DEFAULTS
                : (paint.recipe === "input" || paint.recipe === "bare-input") &&
                    (context.kind === "text-field" || context.kind === "text-area")
                  ? paint.recipe === "input" && context.kind === "text-field"
                    ? INPUT_DEFAULTS
                    : TEXT_FIELD_DEFAULTS
                  : paint.recipe === "status-bar"
                    ? STATUS_BAR_DEFAULTS
                    : paint.recipe === "data-table-header"
                      ? DATA_TABLE_HEADER_DEFAULTS
                      : paint.recipe === "data-table-header-sortable"
                        ? DATA_TABLE_HEADER_SORTABLE_DEFAULTS
                        : paint.recipe === "segmented-bar"
                          ? SEGMENTED_BAR_DEFAULTS
                          : paint.recipe === "segmented-item"
                            ? SEGMENTED_ITEM_DEFAULTS
                            : paint.recipe === "segmented-pill-bar"
                              ? SEGMENTED_PILL_BAR_DEFAULTS
                              : paint.recipe === "segmented-pill-item"
                                ? SEGMENTED_PILL_ITEM_DEFAULTS
                                : paint.recipe === "tabs"
                                  ? TABS_DEFAULTS
                                  : paint.recipe === "tab"
                                    ? TAB_DEFAULTS
                                    : paint.recipe === "tabs-subtle"
                                      ? TABS_SUBTLE_DEFAULTS
                                      : paint.recipe === "tab-subtle"
                                        ? TAB_SUBTLE_DEFAULTS
                                        : paint.recipe === "tabs-connected"
                                          ? TABS_CONNECTED_DEFAULTS
                                          : paint.recipe === "tab-connected"
                                            ? TAB_CONNECTED_DEFAULTS
                                            : paint.recipe === "tab-panel"
                                              ? TAB_PANEL_DEFAULTS
                                              : paint.recipe === "tabs-connected-bottom"
                                                ? TABS_CONNECTED_BOTTOM_DEFAULTS
                                                : paint.recipe === "tab-connected-bottom"
                                                  ? TAB_CONNECTED_BOTTOM_DEFAULTS
                                                  : paint.recipe === "tab-panel-bottom"
                                                    ? TAB_PANEL_BOTTOM_DEFAULTS
                                                    : undefined;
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
  if (context.focusWithin) apply(defaults?.paint.states?.focusWithin);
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
