// Tabs recipe — the tab-strip container (spec §UI custom-elements cb-tabs;
// Navigation/selection group). The `variant` axis (default / subtle) lives here
// as a declarative recipe (widget-variants-via-recipes: NOT a hand-rolled lookup
// map), resolving to the strip's own box style PLUS descendant-selector blocks
// that reach the slotted <Tab> markers (data-tab) — exactly the way v1's
// css/cb-tabs.css scoped its `:host` / `:host([variant="subtle"])` rules over
// the strip and its `::slotted(cb-tab)` children.
//
// Values are LIFTED VERBATIM from css/cb-tabs.css (the v1 source of truth):
//   :host                       → baseStyle
//   ::slotted(cb-tab)           → `& [data-tab]` (base tab box)
//   ::slotted(cb-tab:hover)     → `& [data-tab]:hover`
//   ::slotted(cb-tab:focus-…)   → `& [data-tab]:focus-visible`
//   ::slotted(cb-tab[active])   → `& [data-tab][data-selected]`
//   ::slotted(cb-tab[disabled]) → `& [data-tab][aria-disabled]`
//   :host([variant="subtle"]) … → the `subtle` variant block (same selectors)
//
// The descendant tab rules live on the STRIP (not per-Tab inline) so the active /
// hover / focus / disabled state styling sits in one place and the subtle variant
// can override it wholesale — mirroring v1's `::slotted` cascade. The selection
// state hook is [data-selected] (v2 CSS model: selection-state-as-data-attr, NOT
// v1's [active] attribute / .is-selected class). Disabled keys off [aria-disabled]
// (the attr the widget stamps), replacing v1's [disabled].
//
// Token-only colors that flip with light/dark automatically — NO per-app
// @media (prefers-color-scheme) override (css-model rule). Cursor via
// var(--cursor-pointer).
import { defineRecipe } from "../recipe.ts";

export const tabsRecipe = defineRecipe({
  // :host { … } — the strip itself.
  baseStyle: {
    flex: "0 0 auto",
    display: "flex",
    flexWrap: "nowrap",
    gap: "2px",
    padding: "4px 6px 0",
    background: "rgb(var(--c-accent) / 0.08)",
    borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
    overflowX: "auto",
    overflowY: "hidden",
    boxSizing: "border-box",
    // ::slotted(cb-tab) — the resting tab box.
    "& [data-tab]": {
      fontFamily: '"VT323", monospace',
      fontSize: "14px",
      // v1 inherits body's `letter-spacing: 0.03em` (css/base.css); the v2 reset
      // sets no global letter-spacing, so restore it here or the tab labels read
      // ~2px narrower than v1 and shift the strip content.
      letterSpacing: "0.03em",
      lineHeight: "normal",
      padding: "4px 14px 5px",
      border: "1px solid rgb(var(--c-accent) / 0.3)",
      borderBottom: "none",
      background: "rgb(var(--c-accent) / 0.04)",
      color: "rgb(var(--c-fg) / 0.65)",
      cursor: "var(--cursor-pointer)",
      marginBottom: "-1px", // overlap the strip's bottom border when active
      whiteSpace: "nowrap",
      flex: "0 0 auto",
      display: "inline-block",
      userSelect: "none",
      outline: "none",
      boxSizing: "border-box",
    },
    // ::slotted(cb-tab:hover)
    "& [data-tab]:hover": { color: "rgb(var(--c-fg) / 0.9)" },
    // ::slotted(cb-tab:focus-visible)
    "& [data-tab]:focus-visible": {
      outline: "1px dotted rgb(var(--c-accent) / 0.85)",
      outlineOffset: "-3px",
    },
    // ::slotted(cb-tab[active]) — selection-state-as-data-attr.
    "& [data-tab][data-selected]": {
      background: "rgb(var(--c-accent) / 0.16)",
      color: "rgb(var(--c-fg) / 0.95)",
      borderColor: "rgb(var(--c-accent) / 0.65)",
      borderBottom: "1px solid rgb(var(--c-accent) / 0.16)",
      fontWeight: 600,
    },
    // ::slotted(cb-tab[disabled])
    "& [data-tab][aria-disabled]": {
      opacity: 0.4,
      pointerEvents: "none",
    },
  },
  variants: {
    default: {},
    // :host([variant="subtle"]) — nested sub-tabs inside another panel.
    subtle: {
      background: "transparent",
      padding: "3px 6px 0",
      borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
      "& [data-tab]": {
        fontSize: "13px",
        padding: "2px 10px 3px",
        border: "1px solid rgb(var(--c-accent) / 0.25)",
        borderBottom: "none",
        background: "rgb(var(--c-accent) / 0.03)",
        color: "rgb(var(--c-fg) / 0.6)",
      },
      "& [data-tab][data-selected]": {
        background: "rgb(var(--c-accent) / 0.12)",
        color: "rgb(var(--c-fg) / 0.95)",
        borderColor: "rgb(var(--c-accent) / 0.5)",
        borderBottom: "1px solid rgb(var(--c-accent) / 0.12)",
        fontWeight: 600,
      },
    },
  },
  defaultProps: { variant: "default" },
});
