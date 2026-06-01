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
//
// PER-BUTTON CHROME (the `& > [role="button"]` block below): v1 styles the
// toolbar's direct-child buttons from the strip itself — `cb-toolbar > button`
// + `cb-toolbar > button .px-icon` in css/base.css (lines ~684-733). That
// chrome (padding 3px 10px, 0.04em tracking, line-height 1, 0.4-alpha border,
// 14px glyphs) differs from the generic Button `toolbar` variant, so we
// re-establish it here as a descendant selector — a faithful port of v1's
// strip-scoped button rule, NOT a generic Button change (visuals only; the
// Button widget API is untouched). The descendant selector (specificity 0,1,1)
// wins over the button's own emotion class (0,1,0), exactly as v1's
// `cb-toolbar > button` beats the bare `button` rule.
import { defineRecipe } from "../recipe.ts";
import type { StyleObject } from "../types.ts";

// v1 css/base.css `cb-toolbar > button` (lines ~684-733): the strip-scoped
// chrome for the direct-child action buttons. Re-applied to every toolbar
// variant via the descendant selector below.
const TOOLBAR_BUTTON: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "6px",
  padding: "3px 10px",
  fontSize: "14px",
  letterSpacing: "0.04em",
  lineHeight: "1",
  minHeight: "0",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.9)",
  flex: "0 0 auto",
  minWidth: 0,
  "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
  "&:active": { background: "rgb(var(--c-accent) / 0.2)" },
  // The leading glyph (Icon emits a <span>; it's the button's only element
  // child — the label is a bare text node). v1: `cb-toolbar > button .px-icon`
  // = 14×14, smaller than the 16px the standalone Icon defaults to.
  "& > span": { width: "14px", height: "14px" },
};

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
    // v1 strip-scoped button chrome (see TOOLBAR_BUTTON above).
    "& > [role=\"button\"]": TOOLBAR_BUTTON,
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
