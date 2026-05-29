// Grid — canvas impl. A box with `display:grid`. Tracks accept the
// same fr()/px()/percent()/minmax()/auto() helpers exported from
// pc-ui-recipes/grid.js, plus a numeric shorthand (`cols: 4` → four
// equal-width fr tracks).

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const Grid = defineWidget((p) =>
  h(
    "box",
    {
      style: {
        display: "grid",
        gridTemplateColumns: p.cols,
        gridTemplateRows: p.rows,
        gap: p.gap,
        padding: p.padding,
      },
    },
    ...(p.children ?? []),
  ),
);
