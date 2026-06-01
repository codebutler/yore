// Empty recipe — the empty-state placeholder's variant × size matrix (the v2
// port of v1 css/cb-empty.css). Declarative recipe (widget-variants-via-recipes),
// NOT a hand-rolled lookup map.
//
// baseStyle is the v1 `:host` block: a centered, dim, italic message at 13px
// with 18px/14px padding and pointer-events off (a placeholder never eats
// clicks). The variant axis carries the two v1 layout modes:
//   - inline  → in-flow `display: block` (v1 default `:host`).
//   - overlay → absolutely positioned `inset: 0` flex-centered over a
//     positioned sibling (v1 `:host([data-overlay])` — padding collapsed to 0).
// The size axis scales font-size + padding around the v1-faithful `md` (13px /
// 18px 14px); sm/lg are proportional extensions for the catalog.
//
// Token-only colors (rgb(var(--c-fg) / α)). The merged StyleObject is handed
// straight to emotion by the widget.
import { defineRecipe } from "../recipe.ts";

export const emptyRecipe = defineRecipe({
  // v1 `:host`: centered dim italic placeholder text, inert to pointer events.
  baseStyle: {
    fontStyle: "italic",
    color: "rgb(var(--c-fg) / 0.55)",
    textAlign: "center",
    pointerEvents: "none",
  },
  variants: {
    // In-flow placeholder (v1 default `:host`).
    inline: {
      display: "block",
    },
    // Centered over a positioned sibling (v1 `:host([data-overlay])`). Padding
    // is collapsed to 0 here; the flex-centering replaces the block padding.
    overlay: {
      position: "absolute",
      inset: "0",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "0",
    },
  },
  // md is the v1-faithful size (13px / 18px 14px); sm + lg scale around it.
  sizes: {
    sm: { fontSize: "11px", padding: "12px 10px" },
    md: { fontSize: "13px", padding: "18px 14px" },
    lg: { fontSize: "16px", padding: "26px 20px" },
  },
  defaultProps: { variant: "inline", size: "md" },
});
