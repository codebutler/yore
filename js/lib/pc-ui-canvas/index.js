// pc-ui-canvas — canvas-painting backend for pc-ui (POC).
//
// Same public surface as pc-ui-dom: apps swap the import path and the
// same component runs unchanged. Architecture mirror:
//
//   * The universal Solid renderer builds a tree of plain-object widget
//     nodes (renderer.js) instead of DOM nodes.
//   * layout.js + paint.js + hit-test.js consume the tree to draw it
//     onto a single <canvas> and route mouse/keyboard input back to the
//     widget callbacks.
//   * defineApp owns the canvas, the ResizeObserver that fits it to the
//     cb-body, and the Solid root lifecycle.
//
// Scope: enough for calc-pcui-canvas — VStack / HStack / Grid / Label /
// Button. ZStack / Spacer / Padding / Canvas / Webview not yet
// implemented. Layout is intentionally simple (fixed heights for
// Label/Button, Grid grows, no measurement of intrinsic text width).

export { defineApp } from "./define-app.js";
export { useKeyHandler } from "./use-key-handler.js";
export { defineWidget } from "./define-widget.js";

// Mirror of pc-ui-dom's importCss re-export. Apps load their own
// style.css via importCss(import.meta.url, "./style.css") and pass the
// resulting sheet to defineApp's styles config.
export { importCss } from "../../css-import.js";

export { VStack } from "./vstack/index.js";
export { HStack } from "./hstack/index.js";
export { Grid } from "./grid/index.js";
export { Label } from "./label/index.js";
export { Button } from "./button/index.js";
export { Icon } from "./icon/index.js";

// Grid track-spec helpers — same shape as pc-ui-dom. Apps stay
// backend-agnostic.
export { fr, px, percent, minmax, auto } from "../pc-ui-recipes/grid.js";
