// Expander recipe — the collapsed/expanded state matrix for the disclosure
// group (widget-variants-via-recipes: declarative recipe, NOT a hand-rolled
// if/else). Faithful port of v1's disclosure block: a fixed 220px-wide box with
// a 1px accent/0.3 border, the header row stacked above the body in normal
// block flow. The `data-collapsed` state branch rotates the twisty -90deg
// (down → right) and hides the body, driven through emotion descendant
// selectors keyed off the marker attrs the widget stamps (data-expander-twisty
// / data-expander-body).
//
// State is a data-attr ([data-collapsed]), not a v1 `.collapsed` class — the v2
// CSS model paints selection/state off data hooks. Token-only colors.
import { defineRecipe } from "../recipe.ts";

// Marker attrs the recipe's descendant rules reach through; kept in sync with
// widgets/expander.tsx.
export const TWISTY_ATTR = "data-expander-twisty";
export const BODY_ATTR = "data-expander-body";

export const expanderRecipe = defineRecipe({
  // The group wrapper — v1's disclosure box: a 220px-wide block framed by a
  // 1px accent/0.3 border, with the header + body stacked in normal flow.
  // box-sizing:border-box so the 1px border sits INSIDE the 220px width (v1's
  // base.css applies `* { box-sizing: border-box }`; v2's reset is out-cascaded
  // by the emotion class on this element, so the box-sizing must be declared on
  // the recipe — matching every other fixed-width bordered recipe). Without it
  // the box renders 222px wide (220 content + 2×1px border), shifting both
  // verticals 1px outward off v1's 220px frame.
  baseStyle: {
    width: "220px",
    boxSizing: "border-box",
    border: "1px solid rgb(var(--c-accent) / 0.3)",
  },
  variants: {
    // Expanded (default) — twisty upright, body visible.
    open: {},
    // Collapsed — rotate the twisty -90deg (chevron points right) and pull the
    // body out of flow.
    collapsed: {
      [`& [${TWISTY_ATTR}]`]: { transform: "rotate(-90deg)" },
      [`& [${BODY_ATTR}]`]: { display: "none" },
    },
  },
  defaultProps: { variant: "open" },
});
