import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

// Adopt the shared library CSS — paint.js probes a hidden element with
// these classes to render variants on canvas without naming any of
// them in code.
registerSheet(importCss(import.meta.url, "../../pc-ui-styles/button.css"));

export const Button = defineWidget((p) =>
  h("button", {
    label: p.label,
    variant: p.variant,
    active: p.active,
    span: p.span,
    onClick: p.onClick,
  }),
);
