// The DOM's recipe stylesheet: every recipe's typed defaults
// (`RECIPE_DEFAULTS`, widget-defaults.ts) lowered by the same declarations
// the renderer writes inline (`style-declarations.ts`). The Skia renderer
// resolves the same defaults (`resolveWidgetStyle`), so the two cannot
// drift; the selectors only say which state a value belongs to.
//
// Cascade: every rule of a recipe has the specificity of its base selector
// (states sit inside `:where`), so source order decides between them, and
// the rules are emitted in the order `resolveWidgetStyle` applies the
// states. Authored inline styles and the renderer's refinement projections
// (`data-yore-paint-*`) outrank all of them, as authored values outrank
// recipe defaults in Skia.

import type { LayoutState, PaintRecipe, PaintRefinementState, PaintState } from "../types.ts";
import {
  BARE_FIELD_DEFAULTS,
  FIELD_PLACEHOLDER,
  MOBILE_CONTROL_DEFAULTS,
  FILE_DROP_ACTIVE,
  RECIPE_DEFAULTS,
  TEXT_AREA_DEFAULTS,
  type WidgetRecipeDefaults,
} from "../widget-defaults.ts";
import { cssColor as color } from "./css-color.ts";
import { PROGRESS_DEFAULTS, progressDefaults } from "../progress-defaults.ts";
import { type Declaration, layoutDeclarations, paintDeclarations } from "./style-declarations.ts";

// Layout keys whose realization depends on the element (renderer-only).
const ELEMENT_LAYOUT_KEYS = new Set(["verticalAlignment", "hidden"]);
// Paint keys the renderer realizes as attributes or composed properties.
const ELEMENT_PAINT_KEYS = new Set([
  "animation",
  "colorScheme",
  "brightness",
  "saturation",
  "menuCaret",
  "scrollbars",
  "states",
  "recipe",
]);

function refuse(what: string, value: object, keys: ReadonlySet<string>): void {
  for (const key of Object.keys(value))
    if (keys.has(key)) throw new Error(`recipe CSS cannot lower ${what}.${key}`);
}

/** A recipe layout's declarations (exported for tests). */
export function lowerRecipeLayout(layout: LayoutState): Declaration[] {
  refuse("layout", layout, ELEMENT_LAYOUT_KEYS);
  return layoutDeclarations(layout);
}

function paintRule(paint: Partial<PaintState>, what: string): Declaration[] {
  const { states: _states, ...rest } = paint;
  refuse(what, rest, ELEMENT_PAINT_KEYS);
  return paintDeclarations(rest);
}

// A refinement's text changes are typography in a full paint state.
function refinementPaint(refinement: PaintRefinementState): Partial<PaintState> {
  const { weight, underline, underlineColor, ...other } = refinement;
  const typography = {
    ...(weight === undefined ? {} : { weight }),
    ...(underline === undefined ? {} : { underline }),
    ...(underlineColor === undefined ? {} : { underlineColor }),
  };
  return Object.keys(typography).length ? { ...other, typography } : other;
}

function cssRule(selector: string, declarations: Declaration[], important = false): string {
  const set = declarations.filter(
    (declaration): declaration is readonly [string, string] => declaration[1] !== undefined,
  );
  const suffix = important ? " !important" : "";
  return set.length
    ? `${selector} { ${set.map(([property, value]) => `${property}:${value}${suffix};`).join(" ")} }`
    : "";
}

const DISABLED = `:disabled, [aria-disabled="true"]`;
const ENABLED = `:not(${DISABLED})`;
// A menu button holds down while its menu is open (scene-layout's `held`).
const HELD = `[aria-pressed="true"], [aria-haspopup="menu"][aria-expanded="true"]`;

const PAINT_STATE_KEYS = new Set(["hover", "pressed", "focus"]);
const DEFAULTS_KEYS = new Set([
  "layout",
  "paint",
  "disabled",
  "focused",
  "focusWithin",
  "semanticPressed",
  "semanticSelected",
  "fileDropActive",
  "semanticSelectedLayout",
  "disabledDirectIcon",
  "menuOpen",
  "disabledHover",
  "firstSibling",
  "lastSibling",
  "nonFirstSibling",
]);

/** A recipe's rules, in `resolveWidgetStyle`'s order (exported for tests).
 *  `element` narrows every selector to one element (a text area's `input`
 *  recipe is its own). */
export function lowerRecipeRules(
  recipe: PaintRecipe,
  defaults: WidgetRecipeDefaults,
  element = "",
): string[] {
  for (const key of Object.keys(defaults))
    if (!DEFAULTS_KEYS.has(key)) throw new Error(`recipe CSS cannot lower recipe.${key}`);
  const states = defaults.paint.states ?? {};
  for (const key of Object.keys(states))
    if (!PAINT_STATE_KEYS.has(key)) throw new Error(`recipe CSS cannot lower paint.states.${key}`);
  const target = `${element}[data-yore-recipe="${recipe}"]`;
  const at = (state: string) => `${target}:where(${state})`;
  const refinement = (state: string, value: PaintRefinementState | undefined, what: string) =>
    value ? cssRule(at(state), paintRule(refinementPaint(value), what)) : "";
  const full = (state: string, value: PaintState | undefined, what: string) =>
    value ? cssRule(at(state), paintRule(value, what)) : "";
  return [
    cssRule(target, [...lowerRecipeLayout(defaults.layout), ...paintRule(defaults.paint, "paint")]),
    defaults.semanticSelectedLayout
      ? cssRule(at(`[aria-selected="true"]`), lowerRecipeLayout(defaults.semanticSelectedLayout))
      : "",
    refinement(`:hover${ENABLED}`, states.hover, "paint.states.hover"),
    refinement(`:active${ENABLED}`, states.pressed, "paint.states.pressed"),
    full(DISABLED, defaults.disabled, "disabled"),
    refinement(`:is(${DISABLED}):hover`, defaults.disabledHover, "disabledHover"),
    refinement(HELD, defaults.semanticPressed, "semanticPressed"),
    refinement(`[aria-selected="true"]`, defaults.semanticSelected, "semanticSelected"),
    refinement("[data-yore-file-drop-active]", defaults.fileDropActive, "fileDropActive"),
    refinement(":focus-visible", states.focus, "paint.states.focus"),
    refinement(":focus", defaults.focused, "focused"),
    refinement(":focus-within", defaults.focusWithin, "focusWithin"),
    full("[data-yore-first-sibling]", defaults.firstSibling, "firstSibling"),
    full("[data-yore-last-sibling]", defaults.lastSibling, "lastSibling"),
    full(":not([data-yore-first-sibling])", defaults.nonFirstSibling, "nonFirstSibling"),
    // An open menu holds its button over authored paint (Skia applies it
    // after authored values, so it is important here).
    defaults.menuOpen
      ? cssRule(
          at(`[aria-haspopup="menu"][aria-expanded="true"]`),
          paintRule(refinementPaint(defaults.menuOpen), "menuOpen"),
          true,
        )
      : "",
    // An icon-only face stays clear while disabled, whatever was authored
    // (Skia applies it over authored paint, so it is important here).
    defaults.disabledDirectIcon
      ? cssRule(
          at(`:is(${DISABLED}):has(> .px-icon)`),
          [["background", color(defaults.disabledDirectIcon.background!)]],
          true,
        )
      : "",
  ].filter(Boolean);
}

/** The ring on any drop target an accepted file drag is over. It precedes
 *  the recipe rules: a recipe's base paint wins over it. */
export function fileDropActiveCss(): string {
  return cssRule("[data-yore-file-drop-active]", paintDeclarations(FILE_DROP_ACTIVE));
}

/** Native form controls start as plain boxes, as every widget does in Skia:
 *  the type and ink of where they sit (the browser gives them its own system
 *  face), and no border, padding or background of the browser's — a recipe
 *  or the widget names the ones it has. Not the line height: a control keeps
 *  its own unless a recipe sets one. Zero specificity: any recipe, native
 *  part rule or inline value wins. */
export const NATIVE_CONTROL_RESET_CSS =
  ":where(button, input, textarea, select) { font-family:inherit; font-size:inherit; font-weight:inherit; font-style:inherit; letter-spacing:inherit; color:inherit; border:0; padding:0; background:none; }";

/** The progress bars' boxes and fills, from `progressDefaults` (which Skia
 *  lays out and paints too). The fill is the native bar's value part. */
export function progressCss(): string {
  const box = (recipe: string, chunky: boolean) => {
    const { layout, paint } = progressDefaults(chunky);
    return cssRule(`[data-yore-recipe="${recipe}"]`, [
      ["appearance", "none"],
      ...layoutDeclarations(layout),
      ...paintDeclarations(paint),
    ]);
  };
  const P = PROGRESS_DEFAULTS;
  const fill = (recipe: string, background: string) =>
    `[data-yore-recipe="${recipe}"]::-webkit-progress-value { background:${background}; transition:width ${P.transitionMs}ms linear; }`;
  const accent = (opacity: number) => color({ token: "accent", opacity });
  return [
    box("progress", false),
    box("progress-chunky", true),
    `[data-yore-recipe^="progress"]::-webkit-progress-bar { background:${color({ token: "input" })}; }`,
    fill("progress", accent(P.fillOpacity)),
    fill(
      "progress-chunky",
      `repeating-linear-gradient(90deg, ${accent(P.chunkyOpacity)} 0 ${P.chunkWidth}px, transparent ${P.chunkWidth}px ${P.chunkPeriod}px)`,
    ),
  ].join("\n");
}

/** Phone mode's touch sizes (`MOBILE_CONTROL_DEFAULTS`) under the mobile
 *  document marker. They outrank recipe defaults, not authored values. */
export function mobileControlsCss(): string {
  const rules = (selector: string, value: { layout: LayoutState; paint: PaintState }) =>
    cssRule(selector, [...layoutDeclarations(value.layout), ...paintDeclarations(value.paint)]);
  const { field, textArea, button } = MOBILE_CONTROL_DEFAULTS;
  return [
    rules(
      `html.mobile :is(input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select)`,
      field,
    ),
    rules("html.mobile textarea", textArea),
    rules("html.mobile button", button),
  ]
    .filter(Boolean)
    .join("\n");
}

/** An empty text field's hint, in `FIELD_PLACEHOLDER`. */
export function placeholderCss(): string {
  return `:where(input, textarea)::placeholder { color:${color(FIELD_PLACEHOLDER)}; }`;
}

/** The recipe stylesheet: every recipe with typed defaults, the text area's
 *  `input` and the bare field. */
export function paintRecipeCss(): string {
  const rules: string[] = [];
  for (const [recipe, defaults] of Object.entries(RECIPE_DEFAULTS) as [
    PaintRecipe,
    WidgetRecipeDefaults,
  ][])
    rules.push(...lowerRecipeRules(recipe, defaults));
  rules.push(...lowerRecipeRules("input", TEXT_AREA_DEFAULTS, "textarea"));
  rules.push(...lowerRecipeRules("bare-input", BARE_FIELD_DEFAULTS));
  return rules.join("\n");
}
