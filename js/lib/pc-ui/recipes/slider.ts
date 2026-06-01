// Slider recipe — the row chrome the Slider widget composes around the Range
// primitive (the v2 CSS model: emotion style:{} only, token colors). The Range
// primitive already bakes v1's pixel-art track + square accent thumb
// (recipes/range.ts, from css/base.css input[type=range]); this recipe owns the
// SURROUNDING row layout + the optional leading-label / trailing-value text,
// matched to v1's `.cam-density` label-plus-slider chrome (origin/main
// js/apps/cam/style.css): an inline-flex row, 6px gap, centered, VT323 13px,
// accent-tinted text.
//
// The only real state v1 expresses on a slider is enabled vs disabled, so that
// is the recipe's variant axis: `disabled` dims the whole row (the Range
// primitive separately dims its own track/thumb via :disabled — this fades the
// label + value readout to match). Token-only colors throughout.
import { defineRecipe } from "../recipe.ts";

export const sliderRecipe = defineRecipe({
  // The row that lays out [label?] [slider] [value?]. Matches v1 `.cam-density`:
  // inline-flex, centered, 6px gap, the VT323 UI font (inherited), accent text.
  baseStyle: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    fontFamily: '"VT323", monospace',
    fontSize: "13px",
    letterSpacing: "0.04em",
    color: "rgb(var(--c-accent) / 0.85)",
  },
  variants: {
    default: {},
    // Disabled state — fade the row's text chrome to match the Range primitive's
    // own :disabled dim (opacity 0.45 in css/base.css).
    disabled: { opacity: 0.45 },
  },
  defaultProps: { variant: "default" },
});

// The trailing value readout — a tabular-numeric span so the number doesn't jitter
// as the slider moves. Inherits the row's VT323/accent text; bumped to a slightly
// dimmer fg tint so it reads as a secondary readout, not a heading.
import type { StyleObject } from "../types.ts";

export const sliderValueStyle: StyleObject = {
  minWidth: "2.5em",
  textAlign: "right",
  fontVariantNumeric: "tabular-nums",
  color: "rgb(var(--c-fg) / 0.75)",
};
