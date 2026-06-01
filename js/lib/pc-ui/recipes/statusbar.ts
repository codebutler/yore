// Statusbar recipe — the OS-standard window footer (spec §UI custom-elements;
// Phase 2 Task 6). Density is the size axis: "default" (26px) / "compact" (trim).
// Declarative recipe, not a hand-rolled map (widget-variants-via-recipes).
//
// Token-only colors that flip with light/dark automatically — NO per-app
// @media (prefers-color-scheme) override (css-model rule: an app-local dark
// override is always wrong; jolly-sagan's statusbar.js carried one, dropped
// here). Values match v1's css/cb-window.css `cb-statusbar` block.
import { defineRecipe } from "../recipe.ts";

export const statusbarRecipe = defineRecipe({
  baseStyle: {
    display: "flex",
    alignItems: "center",
    // Pin border-box so `minHeight` + `padding` resolve to a 26px total bar
    // (padding eats into the min-height) — matching v1, where css/base.css's
    // global `* { box-sizing: border-box }` reaches cb-statusbar. The v2 reset
    // sets the same `*` rule, but the proven pixel-exact primitives
    // (formControlStyle: Input/FileInput at 0.00%) pin it on the style anyway
    // rather than trust the cross-shadow cascade; without it the bar renders
    // content-box (min-height as content + padding ≈ 34px), ~9px too tall and
    // off-center vs v1's 26px.
    boxSizing: "border-box",
    minHeight: "26px",
    borderTop: "1px solid rgb(var(--c-accent) / 0.3)",
    padding: "4px 10px",
    fontFamily: '"VT323", monospace',
    fontSize: "14px",
    color: "rgb(var(--c-fg) / 0.5)",
    background: "rgb(var(--c-accent) / 0.06)",
    // Status text never wraps — a footer that grows a second row reads as
    // broken. Ellipsize instead; flex children get the same via "& > *".
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    "& > *": {
      minWidth: 0,
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    },
    "& a": { color: "rgb(var(--c-accent) / 0.85)", textDecoration: "underline" },
    "& a:hover": { color: "rgb(var(--c-accent))" },
  },
  sizes: {
    default: {},
    compact: { minHeight: "20px", padding: "2px 8px", fontSize: "12px" },
  },
  defaultProps: { size: "default" },
});
