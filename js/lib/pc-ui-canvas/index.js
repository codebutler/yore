// pc-ui-canvas — canvas/Skia backend for pc-ui.
//
// Public surface re-exports the universal widgets from js/lib/pc-ui/
// (apps and the DOM backend consume the same set). This barrel also
// exports:
//
//   * defineApp / useKeyHandler / importCss — backend-specific
//     shell-integration helpers.
//   * h                                     — bound hyperscript
//                                             primitives.js uses to
//                                             build trees.
//
// Apps don't import widgets from this file directly — they import
// "pc-ui" (the import-map specifier) which resolves here OR to
// pc-ui-dom depending on the host page.

import { h } from "./renderer.js";

export { defineApp } from "./define-app.js";
export { useKeyHandler } from "./use-key-handler.js";
export { importCss } from "../../css-import.js";
export { h };

// Universal widget surface, shared with pc-ui-dom.
export { Box, Text, Image } from "../pc-ui/primitives.js";
export { VStack, HStack, Grid } from "../pc-ui/widgets/stack.js";
export { Label } from "../pc-ui/widgets/label.js";
export { Button } from "../pc-ui/widgets/button.js";
export { Icon } from "../pc-ui/widgets/icon.js";
// Track-spec helpers (fr/px/percent/minmax/auto) live in
// pc-ui-recipes/grid.js. They're not re-exported from the widget
// barrel because no app uses them — `cols: N` shorthand covers
// today's call sites. Import directly if you need a richer template.

// DOM-only widget stubs — Canvas / Checkbox / Radio / Select wrap
// native HTML elements that don't exist on the Skia surface. Apps
// that depend on them are effectively DOM-only; on the canvas
// backend they render as empty boxes so imports resolve.
export function Canvas() {
  return h("box", { style: null });
}
export function Checkbox() {
  return h("box", { style: null });
}
export function Radio() {
  return h("box", { style: null });
}
export function Select() {
  return h("box", { style: null });
}
export function TextField() {
  return h("box", { style: null });
}
