// Icon — canvas impl. A box with icon content. Size defaults to 16
// (matching the DOM backend's `.px-icon` 1em sizing at the default
// font size); color falls through CSS inheritance from the parent box
// — `Icon` only sets it explicitly when the caller does.

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const Icon = defineWidget((p) =>
  h("box", {
    style: () => {
      const size = typeof p.size === "function" ? p.size() : p.size;
      const color = typeof p.color === "function" ? p.color() : p.color;
      const out = {};
      if (size != null) {
        out.width = size;
        out.height = size;
        out.fontSize = size;
      }
      if (color) out.color = color;
      return out;
    },
    icon: p.name,
  }),
);
