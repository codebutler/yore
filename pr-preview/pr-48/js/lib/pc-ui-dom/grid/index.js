import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";

registerSheet(importCss(import.meta.url, "../../pc-ui-styles/grid.css"));

export const Grid = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classNameFor(p, "pcui-grid"),
      style: () =>
        styleStr(p, `grid-template-columns: repeat(${p.cols ?? 1}, 1fr); gap: ${p.gap ?? 0}px`),
    },
    ...(p.children ?? []),
  ),
);
