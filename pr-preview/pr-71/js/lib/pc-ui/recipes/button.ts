// Button recipe — the full variant matrix (spec §Widget catalog; Lessons-from-v1
// #1: all 9 variants ship). This is the single source of the variant×base
// composition the Button widget renders through (widget-variants-via-recipes:
// declarative recipe, NOT hand-rolled per-widget if/else or lookup maps).
//
// Shape note: the recipe owns baseStyle + the 9 `variants` (the variant axis).
// SIZE is intentionally NOT a recipe axis here — defineRecipe applies sizes
// AFTER variants (size wins; pinned by recipe.test.ts), but several variants
// (link/mini/toolbar/help) define their OWN geometry that must win over the size
// prop. So the widget applies SIZE_STYLE *before* the variant blob (baseStyle
// carries no padding/font-size/min-height, so size and base never conflict).
// State branches are emotion nested selectors (&:hover / &:active) inside each
// style block — they resolve to a MERGED StyleObject the widget feeds to emotion.
//
// Derived from branch claude/jolly-sagan-aH8AO (js/lib/pc-ui-recipes/button.js,
// base + subtle/primary) and EXPANDED to the v2 catalog with v1-matching values.
import { defineRecipe } from "../recipe.ts";

export const buttonRecipe = defineRecipe({
  // The shared base every variant builds on: an inline-flex row, centered, with
  // a pointer cursor and the inherited UI font. Token-only colors throughout.
  // Carries NO padding/font-size/min-height — those are the size axis (applied
  // by the widget) and the geometry-defining variants.
  baseStyle: {
    // border-box so the size axis's min-height is the TOTAL box height (v1's
    // `* { box-sizing: border-box }` reset gives its <button> the same): without
    // it the emotion box falls to content-box and min-height inflates the box by
    // padding+border (24px min-height + 3px×2 pad + 1px×2 border = 32px instead
    // of v1's 26px). Mirrors text-field / form-control recipes, which set it for
    // the same reason.
    boxSizing: "border-box",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    letterSpacing: "0.05em",
    lineHeight: "18px",
    userSelect: "none",
    cursor: "var(--cursor-pointer)",
    border: "1px solid transparent",
    color: "rgb(var(--c-fg) / 0.9)",
    background: "var(--bg-button)",
    borderColor: "rgb(var(--c-accent) / 0.4)",
    "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
    "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
  },
  variants: {
    default: {},
    // The affirmative action button. v1's real "primary" is NOT a base.css
    // `button[data-kind=primary]` (dead CSS, no render site) — it is
    // `.cb-dialog-btn.primary` (css/cb-dialog.css:89), so this variant matches
    // that exactly: an accent/0.18 fill with an accent/0.7 border and accent/0.95
    // label, plus the dialog button's own geometry (15px font, 3px 16px padding,
    // 72px min-width) — which, like link/mini/toolbar/help, the variant carries
    // itself so it wins over the size axis the widget applies first.
    primary: {
      background: "rgb(var(--c-accent) / 0.18)",
      borderColor: "rgb(var(--c-accent) / 0.7)",
      color: "rgb(var(--c-accent) / 0.95)",
      fontSize: "15px",
      padding: "3px 16px",
      minWidth: "72px",
      "&:hover": { background: "rgb(var(--c-accent) / 0.28)" },
      "&:active": { background: "rgb(var(--c-accent) / 0.28)" },
    },
    // Borderless until hover — a low-emphasis chrome button.
    subtle: {
      background: "transparent",
      borderColor: "transparent",
      "&:hover": {
        background: "rgb(var(--c-accent) / 0.08)",
        borderColor: "rgb(var(--c-accent) / 0.25)",
      },
    },
    // Fully transparent, text-link feel; tint only on hover.
    ghost: {
      background: "transparent",
      borderColor: "transparent",
      "&:hover": {
        background: "rgb(var(--c-accent) / 0.1)",
        borderColor: "rgb(var(--c-accent) / 0.3)",
      },
    },
    // Renders as an inline accent link.
    link: {
      background: "transparent",
      borderColor: "transparent",
      color: "rgb(var(--c-accent))",
      padding: "0",
      minHeight: "0",
      "&:hover": { background: "transparent", textDecoration: "underline" },
    },
    // Compact toolbar button.
    toolbar: {
      background: "var(--bg-button)",
      borderColor: "rgb(var(--c-accent) / 0.3)",
      padding: "2px 8px",
      minHeight: "22px",
      "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
    },
    // Tiny dense button (Winamp SHUF/REP feel).
    mini: {
      padding: "0 6px",
      fontSize: "11px",
      minHeight: "16px",
      lineHeight: "1",
    },
    // Square icon button — padding collapsed in the widget's iconOnly merge.
    iconOnly: {
      background: "transparent",
      borderColor: "transparent",
      "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
    },
    // Classic round "?" help button.
    help: {
      borderRadius: "50%",
      aspectRatio: "1 / 1",
      padding: "0",
      minWidth: "20px",
      minHeight: "20px",
      fontWeight: "bold",
      borderColor: "rgb(var(--c-accent) / 0.6)",
    },
  },
  defaultProps: { variant: "default" },
});
