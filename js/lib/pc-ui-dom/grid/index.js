import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { classNameFor, styleStr } from "../style-helpers.js";
import { importCss } from "../../../css-import.js";
import { registerSheet } from "../sheets.js";
import { tracksToCss, normalizeGap } from "../../pc-ui-recipes/grid.js";
import { layoutStyleString } from "../layout-props.js";

registerSheet(importCss(import.meta.url, "../../pc-ui-styles/grid.css"));

// gridFlow values pass through to CSS gridAutoFlow ("row", "column",
// "dense", "row dense", "column dense").
export const Grid = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classNameFor(p, "pcui-grid"),
      style: () => {
        const parts = [];
        const cols = tracksToCss(p.cols ?? 1);
        if (cols) parts.push(`grid-template-columns: ${cols}`);
        if (p.rows != null) {
          const rows = tracksToCss(p.rows);
          if (rows) parts.push(`grid-template-rows: ${rows}`);
        }
        const gap = normalizeGap(p.gap);
        if (gap) {
          if (gap.column === gap.row) parts.push(`gap: ${gap.column}px`);
          else parts.push(`column-gap: ${gap.column}px`, `row-gap: ${gap.row}px`);
        }
        if (p.flow) parts.push(`grid-auto-flow: ${p.flow}`);
        const layout = layoutStyleString(p);
        if (layout) parts.push(layout);
        return styleStr(p, parts.join("; "));
      },
    },
    ...(p.children ?? []),
  ),
);
