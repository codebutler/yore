// pc-ui-canvas — canvas/Skia backend for pc-ui.
//
// Public surface re-exports the universal widgets from js/lib/pc-ui/
// (apps and the DOM backend consume the same set). This barrel adds
// canvas-specific bits:
//
//   * defineApp        — wires the app to a cb-window with a Skia
//                        surface, drives layout + paint on signal change.
//   * useKeyHandler    — keyboard input bridge.
//   * importCss        — sheet helper for app-supplied CSS (a no-op on
//                        canvas at body level, but recognized so apps
//                        don't need a backend-conditional import).
//
// Apps don't import widgets from this file directly — they import
// "pc-ui" (the import-map specifier) which resolves here OR to
// pc-ui-dom depending on the host page.

export { defineApp } from "./define-app.js";
export { useKeyHandler } from "./use-key-handler.js";
export { importCss } from "../../css-import.js";

// Universal widget surface, shared with pc-ui-dom.
export { Box, Text, Image } from "../pc-ui/primitives.js";
export { VStack, HStack, Grid } from "../pc-ui/widgets/stack.js";
export { Label } from "../pc-ui/widgets/label.js";
export { Button } from "../pc-ui/widgets/button.js";
export { Icon } from "../pc-ui/widgets/icon.js";
export { fr, px, percent, minmax, auto } from "../pc-ui-recipes/grid.js";

// Canvas widget stub. The HTML5 <canvas> escape hatch is fundamentally
// a DOM construct (needs a 2D context); on the Skia backend we return
// an empty Box so apps that import it don't crash, but the draw
// callback is silently dropped. Apps that depend on Canvas should not
// be running through this backend.
export function Canvas() {
  return { kind: "box", style: null, children: [] };
}
