// HStack — canvas impl. A box with `display:flex; flex-direction:row`.

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const HStack = defineWidget((p) =>
  h(
    "box",
    {
      style: {
        display: "flex",
        flexDirection: "row",
        padding: p.padding,
        gap: p.gap,
      },
    },
    ...(p.children ?? []),
  ),
);
