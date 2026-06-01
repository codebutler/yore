// Button recipe — library universals only. The base button style + the
// `subtle` / `primary` emphasis variants. Apps that need more variants
// extend in their own recipe and pass it to the widget (TBD widget API)
// or call `defineRecipe` themselves.
//
// Carried verbatim from branch claude/jolly-sagan-aH8AO
// (js/lib/pc-ui-recipes/button.js), ported to TS: `defineStyleConfig` →
// the already-carried `defineRecipe` (js/lib/pc-ui/recipe.ts). The
// emotion style objects (VT323, token colors, &:hover / &:active /
// &.is-active state branches) are unchanged — they resolve to a MERGED
// StyleObject the widgets feed straight to emotion.
import { defineRecipe } from "../recipe.ts";

export const buttonRecipe = defineRecipe({
  baseStyle: {
    fontFamily: '"VT323", monospace',
    fontSize: 18,
    padding: "8px 0",
    border: "1px solid rgb(var(--c-accent) / 0.4)",
    background: "var(--bg-button)",
    color: "rgb(var(--c-fg) / 0.9)",
    cursor: "var(--cursor-pointer)",
    textAlign: "center",
    userSelect: "none",
    "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
    "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
  },
  variants: {
    subtle: {
      background: "rgb(var(--c-accent) / 0.07)",
      fontWeight: "600",
      "&:hover": { background: "rgb(var(--c-accent) / 0.16)" },
      "&.is-active": {
        background: "rgb(var(--c-accent) / 0.28)",
        color: "rgb(var(--c-fg) / 1)",
      },
    },
    primary: {
      background: "rgb(var(--c-accent) / 0.18)",
      fontWeight: "600",
      "&:hover": { background: "rgb(var(--c-accent) / 0.28)" },
    },
  },
});
