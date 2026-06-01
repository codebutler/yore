// Slider recipe — the row chrome the Slider widget composes around the Range
// primitive (the v2 CSS model: emotion style:{} only, token colors). The Range
// primitive already bakes v1's pixel-art track + square accent thumb
// (recipes/range.ts, from css/base.css input[type=range]); this recipe owns the
// SURROUNDING row layout + the optional leading-label / trailing-value text,
// matched to v1's bare label-plus-slider markup (origin/main amp/cam/slide
// templates wrap the `input[type=range]` in a flex row): an inline-flex,
// vertically centered row with an 8px gap, the VT323 UI font inherited verbatim
// (no row-level size / letter-spacing / color), and a secondary-fg value readout.
//
// The only real state v1 expresses on a slider is enabled vs disabled, so that
// is the recipe's variant axis: `disabled` dims the whole row (the Range
// primitive separately dims its own track/thumb via :disabled — this fades the
// label + value readout to match). Token-only colors throughout.
import { defineRecipe } from "../recipe.ts";

export const sliderRecipe = defineRecipe({
  // The row that lays out [label?] [slider] [value?]. Matches v1's bare
  // label-plus-slider markup (origin/main amp/cam/slide templates wrap the
  // `input[type=range]` in a flex row): inline-flex, vertically centered, an 8px
  // gap between the slider and its value readout. The row imposes NO font size /
  // letter-spacing / color of its own — the value readout and any leading label
  // inherit the surrounding VT323 UI font verbatim, exactly as v1's plain row
  // `<div>` does (a row-level fontSize/letterSpacing would shrink + track the
  // value text away from v1's inherited 16px glyphs).
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    fontFamily: '"VT323", monospace',
  },
  variants: {
    default: {},
    // Disabled state — fade the row's text chrome to match the Range primitive's
    // own :disabled dim (opacity 0.45 in css/base.css).
    disabled: { opacity: 0.45 },
  },
  defaultProps: { variant: "default" },
});

// The trailing value readout — a tabular-numeric span so the digits don't jitter
// as the slider moves. Matches v1's value `<span>` exactly (origin/main slider
// markup): the inherited VT323 UI font (no width reservation / no right-align, so
// the number sits flush after the 8px row gap, just as v1 renders it) at the
// secondary `rgb(var(--c-fg) / 0.7)` fg tint.
import type { StyleObject } from "../types.ts";

export const sliderValueStyle: StyleObject = {
  fontVariantNumeric: "tabular-nums",
  color: "rgb(var(--c-fg) / 0.7)",
};
