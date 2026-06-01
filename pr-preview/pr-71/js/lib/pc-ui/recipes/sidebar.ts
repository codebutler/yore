// Sidebar recipe — the left-rail nav container (spec §UI custom-elements
// cb-sidebar; Phase 2 Task 5). The variant×density matrix lives here as a
// declarative recipe (widget-variants-via-recipes: NOT a hand-rolled lookup
// map). Both axes resolve to DESCENDANT-SELECTOR blocks that reach into the
// rail's section/item markers — `variant: "compact"` hides section headers,
// `density: "tight"` trims item vertical padding — exactly the way v1's
// css/cb-sidebar.css scoped those tweaks off the rail.
//
// Token-only colors that flip with light/dark automatically — NO per-app
// @media (prefers-color-scheme) override (css-model rule). Values match v1's
// css/cb-sidebar.css `:host(cb-sidebar)` block, with the data-* marker
// selectors substituted for the former custom-element tags (the v2 CSS model:
// data-* is the query/selector surface, never a .cb-*/tag hook).
//
// The descendant selectors key off the SidebarSection/SidebarItem data hooks
// (data-sidebar-section / data-sidebar-item), kept in sync with widgets/
// sidebar.ts (SECTION_ATTR / ITEM_ATTR there). defineRecipe applies the size
// axis after the variant axis, but the two write disjoint selectors, so order
// is moot.
import { defineRecipe } from "../recipe.ts";

export const sidebarRecipe = defineRecipe({
  baseStyle: {
    display: "flex",
    flexDirection: "column",
    overflowY: "auto",
    padding: "6px 0",
    background: "rgb(var(--c-accent) / 0.03)",
    borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
    userSelect: "none",
    flex: "0 0 auto",
    minWidth: 0,
  },
  // The "variant" axis: default keeps section headers, compact hides them.
  variants: {
    default: {},
    compact: {
      "& [data-sidebar-section][data-header]::before": { display: "none" },
    },
  },
  // The "density" axis (carried as the recipe `size` slot): tight trims the
  // item vertical padding for high-count lists (e.g. dense mail folders).
  sizes: {
    default: {},
    tight: {
      "& [data-sidebar-item]": { paddingTop: "1px", paddingBottom: "1px" },
    },
  },
  defaultProps: { variant: "default", size: "default" },
});
