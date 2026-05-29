import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

registerSheet(importCss(import.meta.url, "../../pc-ui-styles/button.css"));

export const Button = defineWidget((p) =>
  h(
    "button",
    {
      class: () => classNameFor(p, "pcui-button"),
      style: () => styleStr(p),
      onclick: p.onClick,
    },
    p.label,
  ),
);
