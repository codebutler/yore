// VStack — canvas impl. A box with `display:flex; flex-direction:column`.
// The widget surface is a thin styling adapter; renderer/layout/paint
// don't care about the widget identity, just the resolved style.

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const VStack = defineWidget((p) =>
  h(
    "box",
    {
      style: {
        display: "flex",
        flexDirection: "column",
        padding: p.padding,
        gap: p.gap,
      },
    },
    ...(p.children ?? []),
  ),
);
