// Card recipe — the variant matrix for the titled bordered panel (the v2 port of
// v1's `.cb-panel`, css/base.css). Single source of the card's variant×base
// composition the Card widget renders through (widget-variants-via-recipes:
// declarative recipe, NOT a hand-rolled lookup map).
//
// `default` is the chrome look — a 1px accent border + faint accent-tinted fill +
// 8px 10px padding. `flush` drops the chrome (border + background + padding) for
// the bare title-on-content look, mirroring v1's `.cb-panel[data-flush]`.
//
// Token-only colors (rgb(var(--c-accent) / α)) so the panel flips with the theme.
import { defineRecipe } from "../recipe.ts";

export const cardRecipe = defineRecipe({
  // The shared base: a flex column that stacks the title above the content with a
  // 6px gap. Geometry (border / background / padding) lives on the variants so
  // `flush` can strip it cleanly.
  baseStyle: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  variants: {
    // Bordered, accent-tinted chrome panel.
    default: {
      border: "1px solid rgb(var(--c-accent) / 0.3)",
      background: "rgb(var(--c-accent) / 0.04)",
      padding: "8px 10px",
    },
    // Chrome-less: just the title-on-content stack, no border / bg / padding.
    flush: {
      border: "0",
      background: "transparent",
      padding: "0",
    },
  },
  defaultProps: { variant: "default" },
});
