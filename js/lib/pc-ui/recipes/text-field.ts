// TextField recipe — the two TextField variant looks, re-created in emotion (the
// v2 CSS model: only reset.css is global, so v1's class/global-rule chrome must
// be baked into style:{}). Two faithful transcriptions of v1 source:
//
//   default  — origin/main css/base.css lines ~103-135: the global
//              `input[type=text|search|…]` chrome. The bare Input primitive
//              already bakes this via recipes/form-control.ts (formControlStyle);
//              this recipe only carries the per-variant geometry the widget
//              layers on (width). So the `default` block is empty — the chrome
//              IS formControlStyle, applied by the Input primitive.
//
//   search   — origin/main js/apps/filer/find.js:53-63 + js/apps/filer/style.css
//              :116-172 (the Filer "Find" bar). A flex row holding a leading
//              px-search glyph, a borderless free-text input that blends into the
//              row's --bg-input fill, and a trailing px-close clear button. The
//              row itself is the bordered field; the input drops its own border.
//
// v1 search-bar geometry (the standalone search field, v1 gallery boot.js
// "text-field" — leading px-search glyph + borderless input + px-close clear):
//   • frame : inline-flex; align-items:center; gap:6px; padding:3px 6px;
//             border 1px accent/0.4; --bg-input fill; box-sizing:border-box.
//   • glyph : 14×14; flex:0 0 auto; the px-glyph painted in currentColor (the
//             body fg/0.9) at opacity 0.6 → effective fg alpha 0.54.
//   • input : flex:1 1 auto; min-width:0; the inherited VT323/14 font; bg
//             transparent; NO own border (border:0) / padding 0 — it blends into
//             the frame; fg/0.9 text; focus has no own outline (the frame is the
//             field).  ::placeholder fg/0.4.
//   • clear : a borderless button; flex:0 0 auto; the px-close glyph at 13×13 in
//             currentColor (fg/0.9) at opacity 0.55 → effective fg alpha ≈ 0.5;
//             hover brightens to fg/0.85.
//
// Token-only colors (rgb(var(--c-*) / α)) + var(--cursor-*); flips light/dark
// automatically. Pure data — no DOM (lives under js/lib/pc-ui/).
import { defineRecipe } from "../recipe.ts";
import type { StyleObject } from "../types.ts";

// The bordered row that hosts the search glyph + input + clear button. Mirrors
// the standalone search-field frame (v1 gallery boot.js "text-field"): an
// inline-flex row, 6px gap, the full css/base.css field border (1px accent/0.4)
// + var(--bg-input) fill so it reads as an input box, and 3px 6px padding.
export const textFieldSearchFrame: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  gap: "6px",
  padding: "3px 6px",
  background: "var(--bg-input)",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  boxSizing: "border-box",
  // Focus-within mirrors v1's input:focus outline being on the field as a whole
  // (the input itself is borderless inside the row).
  "&:focus-within": { outline: "1px solid rgb(var(--c-accent) / 0.6)", outlineOffset: "-1px" },
};

// The leading search glyph tint. v1 paints the px-glyph with currentColor (the
// body's rgb(var(--c-fg)/0.9)) at opacity 0.6 → an effective alpha of 0.9×0.6 =
// 0.54. We bake that resolved alpha so the glyph matches regardless of the
// host's inherited color.
export const textFieldSearchGlyphColor = "rgb(var(--c-fg) / 0.54)";

// The trailing clear button. v1 paints its px-glyph with currentColor (fg/0.9)
// at opacity 0.55 → effective alpha 0.9×0.55 ≈ 0.5. The button brightens on
// hover (matching .cb-filer-find-close:hover's fg/0.85). The glyph follows
// currentColor so the hover-brighten reaches it.
export const textFieldClearButton: StyleObject = {
  flex: "0 0 auto",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "0",
  border: "0",
  background: "transparent",
  color: "rgb(var(--c-fg) / 0.5)",
  cursor: "var(--cursor-pointer)",
  "&:hover": { color: "rgb(var(--c-fg) / 0.85)" },
};

// The free-text input INSIDE the search frame: it drops the css/base.css field
// chrome (border/padding/bg/focus-outline) so it blends into the surrounding
// frame, keeping only the inherited font + the fg/0.9 text color + the fg/0.4
// placeholder. The frame is the visible field.
export const textFieldSearchInput: StyleObject = {
  flex: "1 1 auto",
  minWidth: "0",
  border: "0",
  padding: "0",
  background: "transparent",
  color: "rgb(var(--c-fg) / 0.9)",
  // VT323/14 is inherited from the UI font, but the bare Input primitive bakes
  // formControlStyle (which we override here); re-assert the family/size so the
  // borderless variant stays VT323/14 regardless of merge order.
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  letterSpacing: "0.03em",
  "&::placeholder": { color: "rgb(var(--c-fg) / 0.4)" },
  "&:focus": { outline: "none" },
};

// Variant axis for the OUTER field geometry. The `default` variant carries no
// chrome of its own (the Input primitive's formControlStyle is the chrome);
// `search` selects the frame row above. Kept as a recipe so the variant axis is
// declarative (widget-variants-via-recipes) rather than an if/else in the widget.
export const textFieldRecipe = defineRecipe({
  baseStyle: { boxSizing: "border-box" },
  variants: {
    default: {},
    search: textFieldSearchFrame,
  },
  defaultProps: { variant: "default" },
});
