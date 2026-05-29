import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

registerSheet(importCss(import.meta.url, "../../pc-ui-styles/spacer.css"));

export const Spacer = defineWidget((p) =>
  h("div", {
    class: () => classNameFor(p, "pcui-spacer"),
    style: () => styleStr(p),
  }),
);
