// Label recipe — library universals only. The base label + the
// `display` / `heading` / `caption` typography variants. App-specific
// label variants (clock-time, cal-dow, etc.) live in the app's own
// recipe.
//
// Carried verbatim from branch claude/jolly-sagan-aH8AO
// (js/lib/pc-ui-recipes/label.js), ported to TS: `defineStyleConfig` →
// the already-carried `defineRecipe` (js/lib/pc-ui/recipe.ts). The
// emotion style objects (token colors, VT323/Bitcount font stacks) are
// unchanged.
import { defineRecipe } from "../recipe.ts";

export const labelRecipe = defineRecipe({
  baseStyle: {
    display: "block",
    fontFamily: "inherit",
    minWidth: 0,
  },
  variants: {
    display: {
      fontFamily: '"Bitcount Single Ink", "VT323", monospace',
      fontSize: 26,
      lineHeight: 1.05,
      textAlign: "right",
      padding: "8px 10px",
      border: "1px solid rgb(var(--c-accent) / 0.3)",
      background: "rgb(var(--c-accent) / 0.04)",
      color: "rgb(var(--c-fg) / 0.9)",
      overflow: "hidden",
      whiteSpace: "nowrap",
    },
    heading: {
      fontSize: 18,
      fontWeight: "600",
      color: "rgb(var(--c-fg) / 1)",
      letterSpacing: "0.04em",
    },
    caption: {
      fontSize: 12,
      opacity: 0.7,
    },
  },
});
