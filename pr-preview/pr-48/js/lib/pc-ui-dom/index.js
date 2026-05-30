// pc-ui-dom — DOM backend for pc-ui.
//
// Public surface re-exports the universal widgets from js/lib/pc-ui/
// (apps and the canvas backend consume the same set). This barrel
// adds DOM-specific bits:
//
//   * defineApp        — mounts the app into a cb-window body, runs
//                        the primitive-tree walker to produce DOM.
//   * useKeyHandler    — keyboard input bridge.
//   * importCss        — sheet helper for app-supplied CSS.
//   * Canvas           — <canvas> escape hatch with reactive draw
//                        callback (DOM-only by nature).
//
// Apps don't import widgets from this file directly — they import
// "pc-ui" (the import-map specifier) which resolves here OR to
// pc-ui-canvas depending on the host page.

export { defineApp } from "./define-app.js";
export { useKeyHandler } from "./use-key-handler.js";
export { importCss } from "../../css-import.js";

// Universal widget surface, shared with pc-ui-canvas.
export { Box, Text, Image } from "../pc-ui/primitives.js";
export { VStack, HStack, Grid } from "../pc-ui/widgets/stack.js";
export { Label } from "../pc-ui/widgets/label.js";
export { Button } from "../pc-ui/widgets/button.js";
export { Icon } from "../pc-ui/widgets/icon.js";
export { fr, px, percent, minmax, auto } from "../pc-ui-recipes/grid.js";

// DOM-only widget — exported here AND from pc-ui-canvas as a no-op
// so the same app import works against either backend (apps that
// actually depend on Canvas are DOM-only).
export { Canvas } from "./widgets/canvas.js";
