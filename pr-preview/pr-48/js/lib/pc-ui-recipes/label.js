// Label recipe — library universals only. The base label + the
// `display` / `heading` / `caption` typography variants. App-specific
// label variants (clock-time, cal-dow, etc.) live in the app's own
// recipe.

import { defineStyleConfig } from "./define-recipe.js";

export const labelRecipe = defineStyleConfig({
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
