// Banner recipe — the variant axis for the Banner widget (spec §Widget catalog,
// Content group). Declarative recipe (widget-variants-via-recipes: NOT a
// hand-rolled lookup map), the single source of the banner's variant×base look.
//
// The three variants reproduce the v1 banner strips pixel-for-pixel:
//   - readonly → the document apps' read-only strip (js/apps/text/style.css
//     .text-banner): an accent-tinted full-width bar with a 1px accent
//     bottom-border (the "this file is read-only" notice in Text/Page/Sheet).
//   - info     → the server notice (js/apps/server/style.css .server-banner):
//     a 3px accent left-border callout with a faint accent fill + dim fg.
//   - warning  → the server warn notice (.server-banner-warn): the info layout
//     with a red left-border + red-tinted fill.
//
// baseStyle carries the box model shared by all three (block, no margin,
// line-height); each variant supplies its own padding, since the readonly strip
// (4px 10px) and the server callouts (6px 10px) differ. Token-only colors except
// the warning red, which v1 hardcodes (rgb(220 60 60)) — there is no danger token.
import { defineRecipe } from "../recipe.ts";

export const bannerRecipe = defineRecipe({
  baseStyle: {
    display: "block",
    margin: "0",
    boxSizing: "border-box",
    fontSize: "13px",
    lineHeight: "1.2",
  },
  variants: {
    // js/apps/text/style.css:17 .text-banner — the canonical read-only strip.
    readonly: {
      padding: "4px 10px",
      background: "rgb(var(--c-accent) / 0.12)",
      borderBottom: "1px solid rgb(var(--c-accent) / 0.35)",
      color: "rgb(var(--c-fg) / 0.85)",
    },
    // js/apps/server/style.css:46 .server-banner — left-border accent callout.
    info: {
      padding: "6px 10px",
      borderLeft: "3px solid rgb(var(--c-accent) / 0.5)",
      background: "rgb(var(--c-accent) / 0.06)",
      color: "rgb(var(--c-fg) / 0.78)",
      lineHeight: "1.45",
    },
    // js/apps/server/style.css:55 .server-banner-warn — red-tinted variant of
    // the info callout (red left-border + fill; v1 hardcodes the danger red).
    warning: {
      padding: "6px 10px",
      borderLeft: "3px solid rgb(220 60 60 / 0.7)",
      background: "rgb(220 60 60 / 0.08)",
      color: "rgb(var(--c-fg) / 0.78)",
      lineHeight: "1.45",
    },
  },
  defaultProps: { variant: "readonly" },
});
