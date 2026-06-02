// Progress recipe — the flat retro accent-tinted bar (spec §Data widgets;
// Phase "widget pixel parity"). Re-creates v1's `progress` element chrome
// (css/base.css `progress` + `::-webkit/-moz-progress-*`, lines ~374-403) in the
// emotion-only model: WE paint the track (border + tint bg) AND the value/hatch
// ourselves, so there is no native-element inner residual to diff.
//
// `size` is the bar-height axis: "default" (8px, v1's element default) / "thin"
// (4px — v1's inline `height:4px` for the thin transfer-row bar). Token-only
// colors that flip with light/dark automatically (NO per-app dark override).
//
// Values match v1 exactly:
//   track  : background rgb(var(--c-accent) / 0.08), 1px solid rgb(var(--c-accent) / 0.35)
//   value  : background rgb(var(--c-accent) / 0.55)
//   indet. : repeating-linear-gradient(-45deg, …/0.08 0 6px, …/0.25 6px 12px)
//   height : 8px default / 4px thin; border-radius 0; overflow hidden.
import { defineRecipe } from "../recipe.ts";

// The TRACK box (the bordered, tinted container). v1's `progress` block.
export const progressTrackRecipe = defineRecipe({
  baseStyle: {
    display: "block",
    boxSizing: "border-box",
    width: "100%",
    background: "rgb(var(--c-accent) / 0.08)",
    border: "1px solid rgb(var(--c-accent) / 0.35)",
    borderRadius: "0",
    overflow: "hidden",
    verticalAlign: "middle",
  },
  sizes: {
    // v1's <progress> default height (css/base.css line 382).
    default: { height: "8px" },
    // v1's inline `height:4px` thin bar (wire tagged-bar / transfer rows).
    thin: { height: "4px" },
  },
  defaultProps: { size: "default" },
});

// The VALUE fill (the `::-webkit-progress-value` / `::-moz-progress-bar`).
// width is set per-call from the value fraction; height fills the track.
// Smooth-fill transition (v1 css/base.css:392: `progress::-webkit-progress-value
// { transition: width 0.2s linear }`).
export const progressValueRecipe = defineRecipe({
  baseStyle: {
    height: "100%",
    background: "rgb(var(--c-accent) / 0.55)",
    transition: "width 0.2s linear",
  },
});

// The INDETERMINATE hatch fill (no `value`) — v1's
// `progress:not([value])::-webkit-progress-bar` diagonal stripe. Painted as the
// track background so it spans the full width.
export const progressIndeterminateBackground =
  "repeating-linear-gradient(-45deg, rgb(var(--c-accent) / 0.08) 0 6px, rgb(var(--c-accent) / 0.25) 6px 12px)";
