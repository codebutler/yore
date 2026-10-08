// The DOM's recipe stylesheet for the recipes whose look is a typed value in
// widget-defaults.ts. Each rule is generated from the same defaults the Skia
// renderer resolves, so the two cannot drift; the selectors only say which
// state a value belongs to.

import type { LayoutState, PaintRecipe, PaintState } from "../types.ts";
import {
  CARD_PILE_CLEAR_DEFAULTS,
  CARD_PILE_DEFAULTS,
  CARD_STATUS_DEFAULTS,
  CARD_TABLE_FELT_DEFAULTS,
  CARD_TABLE_SCENE_DEFAULTS,
  INPUT_DEFAULTS,
  LCD_BEZEL_DEFAULTS,
  LCD_BRAND_DEFAULTS,
  LCD_BUTTON_DEFAULTS,
  LCD_DEVICE_SHELL_DEFAULTS,
  LCD_GLOW_DEFAULTS,
  LINK_DEFAULTS,
  LIST_ROW_DEFAULTS,
  LISTBOX_DEFAULTS,
  PLAYING_CARD_BACK_DEFAULTS,
  PLAYING_CARD_DEFAULTS,
  SCROLL_REGION_DEFAULTS,
  SELECT_DEFAULTS,
  TASKBAR_START_DEFAULTS,
  TEXT_AREA_DEFAULTS,
  THROBBER_DEFAULTS,
  WINDOW_DEFAULTS,
  type RecipeRefinement,
} from "../widget-defaults.ts";
import { cssColor as color } from "./css-color.ts";
import { cssCursor } from "./css-cursor.ts";
import { domFontFamily } from "./dom-fonts.ts";
import {
  backgroundImage,
  borderRadius,
  boxShadows,
  insets,
  length,
  transform,
} from "./paint-css.ts";

type Declarations = Array<[property: string, value: string]>;

const MOTION_PROPERTY: Partial<Record<string, string>> = {
  transform: "transform",
  shadow: "box-shadow",
  opacity: "opacity",
  background: "background-color",
  foreground: "color",
};

// The keys the generator lowers. A recipe value it would silently drop is
// an error: the DOM and Skia would disagree about the recipe.
const LAYOUT_KEYS = new Set([
  "boxSizing",
  "mode",
  "inline",
  "align",
  "position",
  "inset",
  "width",
  "height",
  "minWidth",
  "maxHeight",
  "gap",
  "padding",
  "margin",
  "overflowX",
  "overflowY",
]);
const PAINT_KEYS = new Set([
  "border",
  "radius",
  "backgroundLayers",
  "background",
  "shadows",
  "outline",
  "foreground",
  "typography",
  "transform",
  "motion",
  "cursor",
  "pointerEvents",
  "touchAction",
  "userSelect",
  "states",
]);
const TYPE_KEYS = new Set(["family", "size", "letterSpacing", "lineHeight", "uppercase"]);

function lowered(what: string, value: object, keys: ReadonlySet<string>): void {
  for (const key of Object.keys(value))
    if (!keys.has(key)) throw new Error(`recipe CSS cannot lower ${what}.${key}`);
}

function layoutDeclarations(layout: LayoutState): Declarations {
  lowered("layout", layout, LAYOUT_KEYS);
  const out: Declarations = [];
  if (layout.boxSizing) out.push(["box-sizing", layout.boxSizing]);
  if (layout.mode === "row" || layout.mode === "column") {
    out.push(["display", layout.inline ? "inline-flex" : "flex"]);
    if (layout.mode === "column") out.push(["flex-direction", "column"]);
  } else if (layout.mode === "block")
    out.push(["display", layout.inline ? "inline-block" : "block"]);
  if (layout.align)
    out.push([
      "align-items",
      layout.align === "start" || layout.align === "end" ? `flex-${layout.align}` : layout.align,
    ]);
  if (layout.position) out.push(["position", layout.position]);
  if (layout.inset) out.push(["inset", insets(layout.inset)]);
  const lengths = [
    ["width", layout.width],
    ["height", layout.height],
    ["min-width", layout.minWidth],
    ["max-height", layout.maxHeight],
  ] as const;
  for (const [property, value] of lengths) if (value) out.push([property, length(value)]);
  if (layout.gap !== undefined) out.push(["gap", `${layout.gap}px`]);
  if (layout.padding) out.push(["padding", insets(layout.padding)]);
  if (layout.margin) out.push(["margin", insets(layout.margin)]);
  if (layout.overflowX) out.push(["overflow-x", layout.overflowX]);
  if (layout.overflowY) out.push(["overflow-y", layout.overflowY]);
  return out;
}

type RecipeValues = Omit<PaintState, "states">;

function paintDeclarations(paint: RecipeValues): Declarations {
  lowered("paint", paint, PAINT_KEYS);
  if (paint.typography) lowered("typography", paint.typography, TYPE_KEYS);
  const out: Declarations = [];
  const rule = (border: NonNullable<PaintState["border"]>) =>
    `${border.width}px ${border.pattern} ${color(border.color)}`;
  if (paint.border) out.push(["border", rule(paint.border)]);
  if (paint.radius !== undefined) out.push(["border-radius", borderRadius(paint.radius)!]);
  // The shorthand, so a state that names a colour also clears the layers
  // under it, as the hand-written rules did.
  if (paint.backgroundLayers || paint.background) {
    const layers = paint.backgroundLayers?.length
      ? backgroundImage(paint.backgroundLayers)
      : undefined;
    out.push([
      "background",
      [layers, paint.background && color(paint.background)].filter(Boolean).join(","),
    ]);
  }
  if (paint.shadows) out.push(["box-shadow", boxShadows(paint.shadows)]);
  if (paint.outline === "none") out.push(["outline", "none"]);
  else if (paint.outline) {
    out.push([
      "outline",
      `${paint.outline.width}px ${paint.outline.pattern ?? "solid"} ${color(paint.outline.color)}`,
    ]);
    out.push(["outline-offset", `${paint.outline.offset}px`]);
  }
  if (paint.foreground) out.push(["color", color(paint.foreground)]);
  const type = paint.typography;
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
  if (type?.uppercase) out.push(["text-transform", "uppercase"]);
  if (paint.transform) out.push(["transform", transform(paint.transform)!]);
  if (paint.motion)
    out.push([
      "transition",
      paint.motion.properties
        .map((property) => {
          const css = MOTION_PROPERTY[property];
          if (!css) throw new Error(`recipe motion of ${property} has no CSS property`);
          return `${css} ${paint.motion!.durationMs}ms ${paint.motion!.easing}`;
        })
        .join(","),
    ]);
  if (paint.cursor) out.push(["cursor", cssCursor(paint.cursor)!]);
  if (paint.pointerEvents) out.push(["pointer-events", paint.pointerEvents]);
  if (paint.touchAction) out.push(["touch-action", paint.touchAction]);
  if (paint.userSelect) out.push(["user-select", paint.userSelect]);
  return out;
}

function cssRule(selector: string, declarations: Declarations): string {
  return declarations.length
    ? `${selector} { ${declarations.map(([property, value]) => `${property}:${value};`).join(" ")} }`
    : "";
}

function recipeRules(
  recipe: PaintRecipe,
  defaults: { readonly layout: LayoutState; readonly paint: RecipeValues },
  element = "",
): string[] {
  return [
    cssRule(`${element}[data-yore-recipe="${recipe}"]`, [
      ...layoutDeclarations(defaults.layout),
      ...paintDeclarations(defaults.paint),
    ]),
  ];
}

function stateRule(selector: string, refinement: RecipeRefinement | undefined): string {
  return refinement ? cssRule(selector, paintDeclarations(refinement)) : "";
}

/** The recipe stylesheet for every recipe with typed defaults that the
 *  hand-written button, tab, toolbar and status rules do not cover. */
export function paintRecipeCss(): string {
  const select = SELECT_DEFAULTS;
  const start = TASKBAR_START_DEFAULTS;
  const lcdButton = LCD_BUTTON_DEFAULTS;
  return [
    ...recipeRules("link", LINK_DEFAULTS),
    ...recipeRules("window", WINDOW_DEFAULTS),
    ...recipeRules("input", INPUT_DEFAULTS),
    stateRule('input[data-yore-recipe="input"]:focus', INPUT_DEFAULTS.focused),
    ...recipeRules("input", TEXT_AREA_DEFAULTS, "textarea"),
    stateRule('textarea[data-yore-recipe="input"]:focus', TEXT_AREA_DEFAULTS.focused),
    ...recipeRules("select", select),
    stateRule('[data-yore-recipe="select"]:hover', select.paint.states.hover),
    stateRule('[data-yore-recipe="select"]:focus-within', select.focusWithin),
    ...recipeRules("listbox", LISTBOX_DEFAULTS),
    ...recipeRules("list-row", LIST_ROW_DEFAULTS),
    ...recipeRules("scroll-region", SCROLL_REGION_DEFAULTS),
    ...recipeRules("taskbar-start", start),
    stateRule('[data-yore-recipe="taskbar-start"]:hover', start.paint.states.hover),
    stateRule('[data-yore-recipe="taskbar-start"]:active', start.paint.states.pressed),
    stateRule('[data-yore-recipe="taskbar-start"][aria-pressed="true"]', start.semanticPressed),
    stateRule('[data-yore-recipe="throbber"]:hover', THROBBER_DEFAULTS.paint.states.hover),
    ...recipeRules("card-table-scene", CARD_TABLE_SCENE_DEFAULTS),
    ...recipeRules("card-table-felt", CARD_TABLE_FELT_DEFAULTS),
    ...recipeRules("card-pile", CARD_PILE_DEFAULTS),
    ...recipeRules("card-pile-clear", CARD_PILE_CLEAR_DEFAULTS),
    ...recipeRules("playing-card", PLAYING_CARD_DEFAULTS),
    ...recipeRules("playing-card-back", PLAYING_CARD_BACK_DEFAULTS),
    ...recipeRules("card-status", CARD_STATUS_DEFAULTS),
    ...recipeRules("lcd-device-shell", LCD_DEVICE_SHELL_DEFAULTS),
    ...recipeRules("lcd-bezel", LCD_BEZEL_DEFAULTS),
    ...recipeRules("lcd-glow", LCD_GLOW_DEFAULTS),
    ...recipeRules("lcd-button", lcdButton),
    stateRule('[data-yore-recipe="lcd-button"]:hover:not(:disabled)', lcdButton.paint.states.hover),
    stateRule(
      '[data-yore-recipe="lcd-button"]:active:not(:disabled)',
      lcdButton.paint.states.pressed,
    ),
    ...recipeRules("lcd-brand", LCD_BRAND_DEFAULTS),
  ]
    .filter(Boolean)
    .join("\n");
}
