// Icon — canvas impl. Emits an `icon` node that paint.js renders by
// fetching the SVG via icon-cache.js, converting each path-d string
// to a Skia Path, and filling them with the current text color
// (matching the CSS `.px-icon { background-color: currentColor }`
// + mask pipeline).
//
// Props:
//   name        — icon name (resolved by ../pc-ui-recipes/icon.js;
//                 see `resolveIconUrl`). Examples: "close", "px-close",
//                 "hackernoon/regular:shuffle", "pc:play-solid", or
//                 a relative/absolute/data URL.
//   size        — pixel size of the (square) icon box. Defaults to 16
//                 so icon-only buttons + standalone glyphs render at
//                 roughly the inherited 1em rest-of-app default.
//   color       — optional override; defaults to current label color
//                 (resolved at paint time from style.color, which falls
//                 back to the c-fg token, matching the DOM cascade).

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";

export const Icon = defineWidget((p) =>
  h("icon", {
    name: p.name,
    size: p.size,
    color: p.color,
  }),
);
