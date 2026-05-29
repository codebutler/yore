import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const Button = defineWidget((p) =>
  h("button", {
    label: p.label,
    variant: p.variant,
    active: p.active,
    span: p.span,
    onClick: p.onClick,
  }),
);
