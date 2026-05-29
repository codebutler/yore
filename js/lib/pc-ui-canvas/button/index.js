// Button — canvas impl. A box with the button recipe + an interactive
// onClick. `:hover`/`:active`/`.is-active` branches in the recipe get
// resolved at paint time against the box's input state — no widget-
// specific handling.
//
// Content: text (`label`) or icon (mutually exclusive). `span` is a
// shorthand for grid-column span; structured `gridColumn` works too.

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { buttonRecipe } from "../../pc-ui-recipes/button.js";

export const Button = defineWidget((p) =>
  h("box", {
    style: () => {
      const variant = typeof p.variant === "function" ? p.variant() : p.variant;
      const base = buttonRecipe({ variant });
      // Grid placement: legacy `span: N` → gridColumn span; explicit
      // gridCol/gridRow pass through.
      const span = typeof p.span === "function" ? p.span() : p.span;
      const gridColumn = span > 1 ? { span } : p.gridCol;
      return gridColumn ? { ...base, gridColumn } : base;
    },
    text: p.icon ? null : p.label,
    icon: p.icon,
    onClick: p.onClick,
    active: p.active,
  }),
);
