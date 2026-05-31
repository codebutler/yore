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
// by the renderer's writeStyleProp. `ref` and `hidden` (plus the
// other DOM-attribute / aria-* / data-* passthroughs) ride at the
// top level instead so h()'s ref-invocation and the renderer's
// attribute writer (which also wraps function-valued props in
// effects) act on them at the host element rather than getting
// swallowed by the emotion class-generation pass.

import { h } from "pc-ui";

// Props that should land on the host element as native attributes /
// event listeners / IDL props rather than getting collapsed into the
// emotion style payload.
const PASSTHROUGH_KEYS = new Set([
  "ref",
  "hidden",
  "id",
  "title",
  "role",
  "tabIndex",
  "tabindex",
  "draggable",
  "contentEditable",
  "contenteditable",
  "spellcheck",
]);
function isPassthrough(key) {
  if (PASSTHROUGH_KEYS.has(key)) return true;
  if (key.startsWith("aria-") || key.startsWith("data-")) return true;
  return false;
}

// Split a single props bag into the {style, …passthroughs} h() shape.
// If the caller passed an explicit `style:` key (object or thunk for
// reactive CSS), honour it verbatim and lift any sibling passthroughs
// alongside; otherwise treat the whole bag as the style payload and
// pluck the passthroughs out.
function splitProps(props) {
  if (!props) return { style: null };
  if (typeof props !== "object" || Array.isArray(props) || typeof props === "function") {
    return { style: props };
  }
  if ("style" in props) {
    const { style, ...rest } = /** @type {any} */ (props);
    /** @type {Record<string, any>} */
    const extra = {};
    for (const [k, v] of Object.entries(rest)) {
      if (isPassthrough(k)) extra[k] = v;
    }
    return { style, ...extra };
  }
  /** @type {Record<string, any>} */
  const style = {};
  /** @type {Record<string, any>} */
  const extra = {};
  for (const [k, v] of Object.entries(props)) {
    if (isPassthrough(k)) extra[k] = v;
    else style[k] = v;
  }
  return { style, ...extra };
}

export const Box = (props, ...children) => h("box", splitProps(props), ...children);

export const Text = (style, value) => {
  const { style: s, ...rest } = splitProps(style);
  return h("text", { style: s, text: value, ...rest });
};

export const Image = (style, src) => {
  const { style: s, ...rest } = splitProps(style);
  return h("image", { style: s, src, ...rest });
};
