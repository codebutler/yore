// Re-export surface for the SVG → path-d pipeline used by
// pc-ui-canvas's icon backend. Composed of two pure-JS, zero-dep
// packages:
//
//   svg-parser       — SVG string → HAST tree (no DOM required, so it
//                      works under bun test as well as the browser).
//   element-to-path  — Converts <rect>, <circle>, <ellipse>, <line>,
//                      <polygon>, <polyline> attributes to a path-d
//                      string. <path> elements pass through unchanged.
//
// Consumer (js/lib/pc-ui-canvas/svg-icon.js) walks the parsed HAST
// tree, hands each shape to elementToPath, collects the d-strings,
// and ultimately feeds each one to CanvasKit's existing
// `Path.MakeFromSVGString` to build the Skia Path for paint.

export { parse } from "svg-parser";
export { default as elementToPath } from "element-to-path";
