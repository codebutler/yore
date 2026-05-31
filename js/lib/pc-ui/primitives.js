// Box, Text, Image — universal primitive constructors. Widgets
// compose these; backends never see them directly. Each primitive is
// a thin adapter over the backend's h() — it pulls the renderer-
// agnostic call shape (style + content) into the renderer-bound
// hyperscript call.
//
// Backend resolution is via the "pc-ui" import-map specifier; this
// file's `h` is whichever backend the host page picked (pc-ui-canvas
// or pc-ui-dom).
//
// The style bag's `className`, `onClick`, and `state` are pulled off
// by the renderer's writeStyleProp. `ref` and `hidden` are extracted
// up here so h()'s ref-invocation and the renderer's attribute writer
// can act on them at the host-element level.

import { h } from "pc-ui";

function liftHostProps(style) {
  if (!style || typeof style !== "object" || Array.isArray(style)) return null;
  const { ref, hidden, ...rest } = /** @type {any} */ (style);
  /** @type {Record<string, any>} */
  const lift = { style: rest };
  if (ref != null) lift.ref = ref;
  if (hidden != null) lift.hidden = hidden;
  return lift;
}

export const Box = (style, ...children) => {
  const lift = liftHostProps(style);
  if (lift) return h("box", lift, ...children);
  return h("box", { style }, ...children);
};

export const Text = (style, value) => {
  const lift = liftHostProps(style);
  if (lift) return h("text", { ...lift, text: value });
  return h("text", { style, text: value });
};

export const Image = (style, src) => {
  const lift = liftHostProps(style);
  if (lift) return h("image", { ...lift, src });
  return h("image", { style, src });
};
