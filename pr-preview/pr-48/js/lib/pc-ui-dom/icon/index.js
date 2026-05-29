// Icon — DOM impl. Mirrors the canvas backend's public surface but
// uses the existing `.px-icon` + `.px-<name>` CSS pipeline from
// css/icons.css. That sheet drives `background-color: currentColor`
// + `mask: var(--icon)`, so the icon inherits the surrounding text
// color automatically — matching the canvas backend's "paint with
// the resolved style.color" behavior.
//
// When the caller passes a URL (relative / absolute / http / data),
// we fall back to a raster <img> — there's no `px-` class registered
// for arbitrary URLs.

import { defineWidget } from "../define-widget.js";
import { h } from "../renderer.js";
import { resolveIconClass } from "../../pc-ui-recipes/icon.js";
import { layoutStyleString } from "../layout-props.js";

function isUrlish(s) {
  return typeof s === "string" && /^(\.{1,2}\/|\/|https?:|data:)/.test(s);
}

export const Icon = defineWidget((p) => {
  return h("span", {
    class: () => {
      const name = typeof p.name === "function" ? p.name() : p.name;
      const cls = resolveIconClass(name);
      return cls ? `px-icon ${cls}` : "px-icon";
    },
    style: () => {
      const size = typeof p.size === "function" ? p.size() : p.size;
      const color = typeof p.color === "function" ? p.color() : p.color;
      const layout = layoutStyleString(p);
      const own = [];
      if (size != null) {
        own.push(`width:${size}px`);
        own.push(`height:${size}px`);
      }
      if (color) own.push(`color:${color}`);
      // Apply `--icon: url(...)` inline for URL-form names so CSS's
      // mask rule picks them up without a registered px-class.
      const name = typeof p.name === "function" ? p.name() : p.name;
      if (isUrlish(name)) own.push(`--icon:url(${name})`);
      return [layout, own.join(";")].filter(Boolean).join(";");
    },
  });
});
