import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

registerSheet(importCss(import.meta.url, "../../pc-ui-styles/label.css"));

export const Label = defineWidget((p) =>
  h(
    "span",
    {
      class: () => classNameFor(p, "pcui-label"),
      style: () => styleStr(p),
    },
    p.text,
  ),
);
