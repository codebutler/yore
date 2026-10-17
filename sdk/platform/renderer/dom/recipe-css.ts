// The DOM's remaining generated rules for form controls: the browser's own
// faces reset to plain boxes, the progress bar's native parts, phone mode's
// touch sizes and the field placeholder. Each is lowered from a typed value
// the Skia renderer reads too (`style-declarations.ts` is the one lowering).
//
// A recipe's own look — its defaults and its hover, pressed, focus, selected
// and disabled states — is no stylesheet: the renderer resolves it with
// `resolveWidgetStyle`, as Skia does, and writes it inline (`restyle` in
// dom-renderer.ts).

import type { LayoutState, PaintState } from "../types.ts";
import { FIELD_PLACEHOLDER, MOBILE_CONTROL_DEFAULTS } from "../widget-defaults.ts";
import { cssColor as color } from "./css-color.ts";
import { PROGRESS_DEFAULTS, progressDefaults } from "../progress-defaults.ts";
import { type Declaration, layoutDeclarations, paintDeclarations } from "./style-declarations.ts";

function cssRule(selector: string, declarations: Declaration[]): string {
  const set = declarations.filter(
    (declaration): declaration is readonly [string, string] => declaration[1] !== undefined,
  );
  return set.length
    ? `${selector} { ${set.map(([property, value]) => `${property}:${value};`).join(" ")} }`
    : "";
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
