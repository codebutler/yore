// Label recipe — the full 8-variant typography matrix (spec §Widget catalog).
// The single source of the Label widget's variant composition
// (widget-variants-via-recipes: declarative recipe, not a hand-rolled map).
//
// No baseStyle: the v2 Label is a bare <span> (inline; v1-matching) with no
// shared base — each variant is self-contained, and the widget layers the size
// axis (font-size / line-height) on top. Colors are token-derived
// (rgb(var(--c-*) / α)); never a literal hex. `error` routes through --c-warn
// (the project's attention token; CLAUDE.md §CSS — there is no separate error
// token). State branches (&:hover) are emotion nested selectors.
//
// Derived from branch claude/jolly-sagan-aH8AO (js/lib/pc-ui-recipes/label.js)
// and aligned to the v2 catalog: the jolly-sagan `display` LCD variant is
// app-specific (Calc/Clock extend in their own recipe), not a library universal.
import { defineRecipe } from "../recipe.ts";

export const labelRecipe = defineRecipe({
  variants: {
    default: { color: "rgb(var(--c-fg))" },
    muted: { color: "rgb(var(--c-fg) / 0.6)" },
    caption: {
      color: "rgb(var(--c-fg) / 0.55)",
      textTransform: "uppercase",
      letterSpacing: "0.04em",
    },
    heading: { color: "rgb(var(--c-fg))", fontWeight: "bold" },
    code: {
      fontFamily: "ui-monospace, monospace",
      color: "rgb(var(--c-fg))",
    },
    link: {
      color: "rgb(var(--c-accent))",
      cursor: "var(--cursor-pointer)",
      "&:hover": { textDecoration: "underline" },
    },
    value: {
      color: "rgb(var(--c-fg))",
      fontVariantNumeric: "tabular-nums",
    },
    error: { color: "rgb(var(--c-warn))" },
  },
  defaultProps: { variant: "default" },
});
