import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

registerSheet(importCss(import.meta.url, "../../pc-ui-styles/zstack.css"));

export const ZStack = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classNameFor(p, "pcui-zstack"),
      style: () => styleStr(p),
    },
    ...(p.children ?? []),
  ),
);
