// Toolbar recipe — the top action-bar strip (spec §UI custom-elements
// cb-toolbar; Phase-2 plan Task 6). Two axes: `variant` (default / floating /
// card chrome) and `size` (the density axis — "default" 30px / "compact" 22px).
// Declarative recipe, not a hand-rolled map (widget-variants-via-recipes).
//
// Token-only colors that flip with light/dark automatically — NO per-app
// @media (prefers-color-scheme) override (css-model rule: an app-local dark
// override is always wrong; jolly-sagan's toolbar.js carried one in its global
// CSS, dropped here). Values match v1's css/base.css toolbar block (the same
// rules jolly-sagan's `.pcui-toolbar` injected globally).
import { defineRecipe } from "../recipe.ts";

export const toolbarRecipe = defineRecipe({
  baseStyle: {
    display: "flex",
    alignItems: "center",
    // Don't grow/shrink in a flex window column — the toolbar is fixed-height
    // chrome, the body scrolls.
    flex: "0 0 auto",
    minHeight: "30px",
    gap: "4px",
    padding: "4px 6px",
    borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
    background: "rgb(var(--c-accent) / 0.04)",
    boxSizing: "border-box",
    minWidth: 0,
    // Clip overflow by default — a toolbar wider than its window used to bleed
    // buttons out the right edge. Apps that want a scrolling toolbar opt in via
    // overflowX: "auto" at the call site.
    overflow: "hidden",
  },
  variants: {
    default: {},
    // Detached floating strip (e.g. a paint tool palette) — bordered, raised.
    floating: {
      position: "absolute",
      border: "1px solid rgb(var(--c-accent) / 0.45)",
      borderBottom: "1px solid rgb(var(--c-accent) / 0.45)",
      background: "var(--bg-window)",
      boxShadow: "2px 2px 0 rgb(var(--c-accent) / 0.2)",
    },
    // Borderless, transparent — sits inside a card body, no chrome line.
    card: {
      borderBottom: "none",
      background: "transparent",
    },
  },
  sizes: {
    default: {},
    compact: { minHeight: "22px", padding: "2px 4px", gap: "2px" },
  },
  defaultProps: { variant: "default", size: "default" },
});
