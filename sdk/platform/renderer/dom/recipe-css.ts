// The DOM's recipe stylesheet for the recipes whose look is a typed value in
// widget-defaults.ts. Each rule is generated from the same defaults the Skia
// renderer resolves, so the two cannot drift; the selectors only say which
// state a value belongs to.

import type { LayoutState, PaintRecipe, PaintRefinementState, PaintState } from "../types.ts";
import {
  EMPTY_STATE_DEFAULTS,
  FILE_DROP_ACTIVE,
  ICON_GRID_DEFAULTS,
  ICON_GRID_TILE_DEFAULTS,
  INPUT_DEFAULTS,
  LINK_DEFAULTS,
  LIST_ROW_DEFAULTS,
  LISTBOX_DEFAULTS,
  PAPER_WINDOW_DEFAULTS,
  RULED_NOTE_DEFAULTS,
  SELECT_DEFAULTS,
  TASKBAR_START_DEFAULTS,
  TEXT_AREA_DEFAULTS,
  THROBBER_DEFAULTS,
  WINDOW_DEFAULTS,
  type WidgetRecipeDefaults,
} from "../widget-defaults.ts";
import { cssColor as color } from "./css-color.ts";
import { cssCursor } from "./css-cursor.ts";
import { domFontFamily } from "./dom-fonts.ts";
import {
  alignContent,
  alignItems,
  borderRadius,
  boxShadows,
  gridLineBackground,
  insets,
  justifyContent,
  length,
  ruledBackground,
} from "./paint-css.ts";

type Declarations = Array<[property: string, value: string]>;

// The keys the generator lowers. A recipe value it would silently drop is
// an error: the DOM and Skia would disagree about the recipe.
const LAYOUT_KEYS = new Set([
  "position",
  "inset",
  "boxSizing",
  "mode",
  "inline",
  "align",
  "justify",
  "contentAlign",
  "width",
  "height",
  "minWidth",
  "maxHeight",
  "padding",
  "overflowX",
  "overflowY",
  "resize",
]);
const PAINT_KEYS = new Set([
  "border",
  "radius",
  "background",
  "shadows",
  "outline",
  "foreground",
  "typography",
  "cursor",
  "pointerEvents",
  "userSelect",
  "touchAction",
  "ruledLines",
  "gridLines",
  "states",
]);
const TYPE_KEYS = new Set(["family", "size", "letterSpacing", "lineHeight", "align", "italic"]);

function lowered(what: string, value: object, keys: ReadonlySet<string>): void {
  for (const key of Object.keys(value))
    if (!keys.has(key)) throw new Error(`recipe CSS cannot lower ${what}.${key}`);
}

// Every layout mode, lowered as the renderer's inline styles lower it
// (`applyLayout`), so a recipe can name any mode a widget can.
function modeDeclarations(mode: NonNullable<LayoutState["mode"]>, inline: boolean): Declarations {
  switch (mode) {
    case "row":
    case "column":
      return [
        ["display", inline ? "inline-flex" : "flex"],
        ["flex-direction", mode],
      ];
    case "grid":
      return [["display", "grid"]];
    case "contents":
      return [["display", "contents"]];
    case "flow":
      // A block formatting context: it contains its floats.
      return [["display", inline ? "inline-block" : "flow-root"]];
    case "stack":
      return [
        ["display", inline ? "inline-block" : "block"],
        ["position", "relative"],
      ];
    case "block":
      return [["display", inline ? "inline-block" : "block"]];
    default: {
      const unknown: never = mode;
      throw new Error(`recipe CSS cannot lower layout mode ${String(unknown)}`);
    }
  }
}

/** A recipe layout's declarations (exported for tests). */
export function lowerRecipeLayout(layout: LayoutState): Declarations {
  return layoutDeclarations(layout);
}

function layoutDeclarations(layout: LayoutState): Declarations {
  lowered("layout", layout, LAYOUT_KEYS);
  const out: Declarations = [];
  if (layout.position) out.push(["position", layout.position]);
  if (layout.inset) out.push(["inset", insets(layout.inset)]);
  if (layout.boxSizing) out.push(["box-sizing", layout.boxSizing]);
  if (layout.mode !== undefined) out.push(...modeDeclarations(layout.mode, layout.inline ?? false));
  if (layout.align) out.push(["align-items", alignItems(layout.align)]);
  if (layout.justify) out.push(["justify-content", justifyContent(layout.justify)]);
  if (layout.contentAlign) out.push(["align-content", alignContent(layout.contentAlign)]);
  const lengths = [
    ["width", layout.width],
    ["height", layout.height],
    ["min-width", layout.minWidth],
    ["max-height", layout.maxHeight],
  ] as const;
  for (const [property, value] of lengths) if (value) out.push([property, length(value)]);
  if (layout.padding) out.push(["padding", insets(layout.padding)]);
  if (layout.overflowX) out.push(["overflow-x", layout.overflowX]);
  if (layout.overflowY) out.push(["overflow-y", layout.overflowY]);
  if (layout.resize) out.push(["resize", layout.resize]);
  return out;
}

// A recipe's base paint and its state refinements lower the same way.
function paintDeclarations(paint: Omit<PaintState, "states"> | PaintRefinementState): Declarations {
  lowered("paint", paint, PAINT_KEYS);
  const out: Declarations = [];
  if (paint.border)
    out.push([
      "border",
      `${paint.border.width}px ${paint.border.pattern} ${color(paint.border.color)}`,
    ]);
  if ("radius" in paint && paint.radius !== undefined)
    out.push(["border-radius", borderRadius(paint.radius)!]);
  const type = "typography" in paint ? paint.typography : undefined;
  // The shorthand, as the hand-written rules wrote it; ruled lines are its
  // first layer.
  if ("ruledLines" in paint && paint.ruledLines)
    out.push(["background", ruledBackground(paint.ruledLines, type?.lineHeight, paint.background)]);
  else if (paint.background) out.push(["background", color(paint.background)]);
  if ("gridLines" in paint && paint.gridLines) {
    const grid = gridLineBackground(paint.gridLines);
    out.push(["background-image", grid.image], ["background-size", grid.size]);
  }
  if ("shadows" in paint && paint.shadows) out.push(["box-shadow", boxShadows(paint.shadows)]);
  if (paint.outline === "none") out.push(["outline", "none"]);
  else if (paint.outline) {
    out.push([
      "outline",
      `${paint.outline.width}px ${paint.outline.pattern ?? "solid"} ${color(paint.outline.color)}`,
    ]);
    out.push(["outline-offset", `${paint.outline.offset}px`]);
  }
  if (paint.foreground) out.push(["color", color(paint.foreground)]);
  if (type) lowered("typography", type, TYPE_KEYS);
  if (type?.family) out.push(["font-family", domFontFamily(type.family)!]);
  if (typeof type?.size === "number") out.push(["font-size", `${type.size}px`]);
  if (typeof type?.letterSpacing === "number")
    out.push(["letter-spacing", `${type.letterSpacing}em`]);
  if (type?.lineHeight !== undefined)
    out.push([
      "line-height",
      typeof type.lineHeight === "number" || type.lineHeight === "normal"
        ? `${type.lineHeight}`
        : length(type.lineHeight),
    ]);
  if (type?.align) out.push(["text-align", type.align]);
  if (type?.italic) out.push(["font-style", "italic"]);
  if (paint.cursor) out.push(["cursor", cssCursor(paint.cursor)!]);
  if ("pointerEvents" in paint && paint.pointerEvents)
    out.push(["pointer-events", paint.pointerEvents]);
  if ("userSelect" in paint && paint.userSelect) out.push(["user-select", paint.userSelect]);
  if ("touchAction" in paint && paint.touchAction) out.push(["touch-action", paint.touchAction]);
  return out;
}

function cssRule(selector: string, declarations: Declarations): string {
  return declarations.length
    ? `${selector} { ${declarations.map(([property, value]) => `${property}:${value};`).join(" ")} }`
    : "";
}

// Where each state a recipe may declare applies, in the order the rules are
// emitted. A state on `paint.states` or the defaults that is not listed here
// throws: it would paint in Skia and nowhere in the DOM.
const PAINT_STATE_SELECTORS = [
  ["hover", ":hover"],
  ["pressed", ":active"],
  ["focus", ":focus-visible"],
] as const;
const DEFAULTS_STATE_SELECTORS = [
  ["focused", ":focus"],
  ["focusWithin", ":focus-within"],
  ["semanticPressed", '[aria-pressed="true"]'],
  ["semanticSelected", '[aria-selected="true"]'],
  ["fileDropActive", "[data-yore-file-drop-active]"],
] as const;
const DEFAULTS_KEYS = new Set(["layout", "paint", ...DEFAULTS_STATE_SELECTORS.map(([key]) => key)]);
const PAINT_STATE_KEYS = new Set<string>(PAINT_STATE_SELECTORS.map(([key]) => key));

/** A recipe's rules: its base rule (`element` prefixes it), then one rule per
 *  state it declares (`stateElement` prefixes those — a field's focus ring is
 *  `input[…]:focus`, more specific than base.css's own `input:focus`). */
function recipeRules(
  recipe: PaintRecipe,
  defaults: WidgetRecipeDefaults,
  { element = "", stateElement = element }: { element?: string; stateElement?: string } = {},
): string[] {
  lowered("recipe", defaults, DEFAULTS_KEYS);
  const states = defaults.paint.states ?? {};
  lowered("paint.states", states, PAINT_STATE_KEYS);
  const target = `[data-yore-recipe="${recipe}"]`;
  const rules = [
    cssRule(`${element}${target}`, [
      ...layoutDeclarations(defaults.layout),
      ...paintDeclarations(defaults.paint),
    ]),
  ];
  for (const [key, selector] of PAINT_STATE_SELECTORS)
    rules.push(stateRule(`${stateElement}${target}${selector}`, states[key]));
  for (const [key, selector] of DEFAULTS_STATE_SELECTORS)
    rules.push(stateRule(`${stateElement}${target}${selector}`, defaults[key]));
  return rules;
}

/** A recipe's rules, empty ones dropped (exported for tests). */
export function lowerRecipeRules(recipe: PaintRecipe, defaults: WidgetRecipeDefaults): string[] {
  return recipeRules(recipe, defaults).filter(Boolean);
}

function stateRule(selector: string, refinement: PaintRefinementState | undefined): string {
  return refinement ? cssRule(selector, paintDeclarations(refinement)) : "";
}

/** The ring on any drop target an accepted file drag is over. It precedes
 *  the recipe rules: a recipe's base paint wins over it. */
export function fileDropActiveCss(): string {
  return cssRule("[data-yore-file-drop-active]", paintDeclarations(FILE_DROP_ACTIVE));
}

/** The recipe stylesheet for every recipe with typed defaults that the
 *  hand-written button, tab, toolbar and status rules do not cover. */
export function paintRecipeCss(): string {
  return [
    ...recipeRules("link", LINK_DEFAULTS),
    ...recipeRules("window", WINDOW_DEFAULTS),
    ...recipeRules("input", INPUT_DEFAULTS, { stateElement: "input" }),
    ...recipeRules("input", TEXT_AREA_DEFAULTS, { element: "textarea" }),
    ...recipeRules("select", SELECT_DEFAULTS),
    ...recipeRules("listbox", LISTBOX_DEFAULTS),
    ...recipeRules("list-row", LIST_ROW_DEFAULTS),
    ...recipeRules("taskbar-start", TASKBAR_START_DEFAULTS),
    ...recipeRules("throbber", THROBBER_DEFAULTS),
    ...recipeRules("paper-window", PAPER_WINDOW_DEFAULTS),
    ...recipeRules("ruled-note", RULED_NOTE_DEFAULTS),
    ...recipeRules("empty-state", EMPTY_STATE_DEFAULTS),
    ...recipeRules("icon-grid", ICON_GRID_DEFAULTS),
    ...recipeRules("icon-grid-tile", ICON_GRID_TILE_DEFAULTS),
  ]
    .filter(Boolean)
    .join("\n");
}
