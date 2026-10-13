// The DOM's recipe stylesheet for the recipes whose look is a typed value in
// widget-defaults.ts. Each rule is generated from the same defaults the Skia
// renderer resolves, so the two cannot drift; the selectors only say which
// state a value belongs to.

import type { LayoutState, PaintRecipe, PaintRefinementState, PaintState } from "../types.ts";
import {
  INPUT_DEFAULTS,
  LINK_DEFAULTS,
  LIST_ROW_DEFAULTS,
  LISTBOX_DEFAULTS,
  SELECT_DEFAULTS,
  TASKBAR_START_DEFAULTS,
  TEXT_AREA_DEFAULTS,
  THROBBER_DEFAULTS,
  WINDOW_DEFAULTS,
} from "../widget-defaults.ts";
import { cssColor as color } from "./css-color.ts";
import { cssCursor } from "./css-cursor.ts";
import { domFontFamily } from "./dom-fonts.ts";
import { borderRadius, boxShadows, insets, length } from "./paint-css.ts";

type Declarations = Array<[property: string, value: string]>;

// The keys the generator lowers. A recipe value it would silently drop is
// an error: the DOM and Skia would disagree about the recipe.
const LAYOUT_KEYS = new Set([
  "boxSizing",
  "mode",
  "inline",
  "width",
  "height",
  "minWidth",
  "maxHeight",
  "padding",
  "overflowY",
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
  "states",
]);
const TYPE_KEYS = new Set(["family", "size", "letterSpacing", "lineHeight"]);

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
  if (layout.boxSizing) out.push(["box-sizing", layout.boxSizing]);
  if (layout.mode !== undefined) out.push(...modeDeclarations(layout.mode, layout.inline ?? false));
  const lengths = [
    ["width", layout.width],
    ["height", layout.height],
    ["min-width", layout.minWidth],
    ["max-height", layout.maxHeight],
  ] as const;
  for (const [property, value] of lengths) if (value) out.push([property, length(value)]);
  if (layout.padding) out.push(["padding", insets(layout.padding)]);
  if (layout.overflowY) out.push(["overflow-y", layout.overflowY]);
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
  // The shorthand, as the hand-written rules wrote it.
  if (paint.background) out.push(["background", color(paint.background)]);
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
  const type = "typography" in paint ? paint.typography : undefined;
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
  if (paint.cursor) out.push(["cursor", cssCursor(paint.cursor)!]);
  if ("pointerEvents" in paint && paint.pointerEvents)
    out.push(["pointer-events", paint.pointerEvents]);
  if ("userSelect" in paint && paint.userSelect) out.push(["user-select", paint.userSelect]);
  return out;
}

function cssRule(selector: string, declarations: Declarations): string {
  return declarations.length
    ? `${selector} { ${declarations.map(([property, value]) => `${property}:${value};`).join(" ")} }`
    : "";
}

function recipeRule(
  recipe: PaintRecipe,
  defaults: { readonly layout: LayoutState; readonly paint: PaintState },
  element = "",
): string {
  return cssRule(`${element}[data-yore-recipe="${recipe}"]`, [
    ...layoutDeclarations(defaults.layout),
    ...paintDeclarations(defaults.paint),
  ]);
}

function stateRule(selector: string, refinement: PaintRefinementState | undefined): string {
  return refinement ? cssRule(selector, paintDeclarations(refinement)) : "";
}

/** The recipe stylesheet for every recipe with typed defaults that the
 *  hand-written button, tab, toolbar and status rules do not cover. */
export function paintRecipeCss(): string {
  const select = SELECT_DEFAULTS;
  const start = TASKBAR_START_DEFAULTS;
  return [
    recipeRule("link", LINK_DEFAULTS),
    recipeRule("window", WINDOW_DEFAULTS),
    recipeRule("input", INPUT_DEFAULTS),
    stateRule('input[data-yore-recipe="input"]:focus', INPUT_DEFAULTS.focused),
    recipeRule("input", TEXT_AREA_DEFAULTS, "textarea"),
    stateRule('textarea[data-yore-recipe="input"]:focus', TEXT_AREA_DEFAULTS.focused),
    recipeRule("select", select),
    stateRule('[data-yore-recipe="select"]:hover', select.paint.states.hover),
    stateRule('[data-yore-recipe="select"]:focus-within', select.focusWithin),
    recipeRule("listbox", LISTBOX_DEFAULTS),
    recipeRule("list-row", LIST_ROW_DEFAULTS),
    recipeRule("taskbar-start", start),
    stateRule('[data-yore-recipe="taskbar-start"]:hover', start.paint.states.hover),
    stateRule('[data-yore-recipe="taskbar-start"]:active', start.paint.states.pressed),
    stateRule('[data-yore-recipe="taskbar-start"][aria-pressed="true"]', start.semanticPressed),
    stateRule('[data-yore-recipe="throbber"]:hover', THROBBER_DEFAULTS.paint.states.hover),
  ]
    .filter(Boolean)
    .join("\n");
}
