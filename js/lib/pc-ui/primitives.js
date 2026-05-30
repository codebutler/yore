// Box, Text, Image — universal primitive constructors. Widgets
// compose these; backends never see them directly. Each primitive is
// a thin adapter over the backend's h() — it pulls the renderer-
// agnostic call shape (style + content) into the renderer-bound
// hyperscript call.
//
// Backend resolution is via the "pc-ui" import-map specifier; this
// file's `h` is whichever backend the host page picked (pc-ui-canvas
// or pc-ui-dom).

import { h } from "pc-ui";

export const Box = (style, ...children) => h("box", { style }, ...children);

export const Text = (style, value) => h("text", { style, text: value });

export const Image = (style, src) => h("image", { style, src });
