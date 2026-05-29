// SVG icon → list of path-d strings. Pure module: no DOM, no wasm,
// no fetch — testable headless under bun.
//
// Pipeline:
//   1. svg-parser turns the SVG string into a HAST tree.
//   2. We walk the tree pulling out every `<path>` and convertible
//      shape element (`<rect>`, `<circle>`, `<ellipse>`, `<line>`,
//      `<polygon>`, `<polyline>`).
//   3. element-to-path converts each shape to an SVG path-d string;
//      `<path>` elements pass their `d` attribute through unchanged.
//   4. The viewBox is read off the root `<svg>` (defaulting to 0 0 24 24,
//      which matches every icon set we ship).
//
// The output (`{ viewBox, paths }`) is what the wasm-side icon-cache
// hands to CanvasKit's `Path.MakeFromSVGString` to build Skia Paths.
// We deliberately ignore SVG `fill="..."` attributes because our icons
// are monochrome masks driven by currentColor at the call site (matching
// the CSS `.px-icon` rule).

import { parse, elementToPath } from "../../../vendor/svg-icon-parser/svg-icon-parser.mjs";

// element-to-path accepts custom key names; HAST uses `tagName` /
// `properties` rather than svgson's `name` / `attributes`.
const E2P_OPTS = { nodeName: "tagName", nodeAttrs: "properties" };

// Elements that element-to-path can convert. `<path>` is special-cased
// because we just take its `d` attribute directly.
const SHAPE_TAGS = new Set(["rect", "circle", "ellipse", "line", "polygon", "polyline"]);

// "0 0 24 24" → { x, y, w, h }. Returns null on malformed input.
function parseViewBox(str) {
  if (typeof str !== "string") return null;
  const parts = str
    .trim()
    .replace(/,/g, " ")
    .split(/\s+/)
    .map((n) => parseFloat(n));
  if (parts.length < 4 || parts.some((n) => isNaN(n))) return null;
  return { x: parts[0], y: parts[1], w: parts[2], h: parts[3] };
}

function walk(node, paths) {
  if (!node || node.type !== "element") return;
  const tag = node.tagName;
  if (tag === "path") {
    const d = node.properties?.d;
    if (typeof d === "string" && d.trim()) paths.push(d.trim());
  } else if (SHAPE_TAGS.has(tag)) {
    try {
      const d = elementToPath(node, E2P_OPTS);
      // element-to-path emits e.g. just "Z" for a polygon with no
      // points; ignore d-strings without any move/draw command.
      if (typeof d === "string" && /[MmLlHhVvCcSsQqTtAa]/.test(d)) {
        paths.push(d.trim());
      }
    } catch {
      // Malformed shape attributes (missing required props, NaN, …) —
      // skip rather than poison the whole icon.
    }
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) walk(child, paths);
  }
}

// Extract drawable paths + viewBox from an SVG string.
// Returns null only for non-string / empty input; missing viewBox falls
// back to 0 0 24 24 (every icon set we ship is 24×24).
export function extractIcon(svgString) {
  if (typeof svgString !== "string" || svgString.length === 0) return null;
  const tree = parse(svgString);
  if (!tree || !Array.isArray(tree.children)) {
    return { viewBox: { x: 0, y: 0, w: 24, h: 24 }, paths: [] };
  }
  // svg-parser wraps the document in a `root`; the `<svg>` element is
  // the first child. If the input is an SVG fragment without a root
  // <svg> we fall back to scanning everything.
  const svgEl = tree.children.find((n) => n?.type === "element" && n.tagName === "svg");
  const viewBox =
    parseViewBox(svgEl?.properties?.viewBox) || { x: 0, y: 0, w: 24, h: 24 };

  /** @type {string[]} */
  const paths = [];
  for (const child of tree.children) walk(child, paths);
  return { viewBox, paths };
}

// Aspect-preserving fit (SVG meet / CSS `mask: center/contain`).
// Returns the affine transform Skia should apply before drawing a
// viewBox-coordinate path: scale, then translate to center it inside
// the destination box.
export function fitContain(viewBox, dstW, dstH) {
  const sx = dstW / viewBox.w;
  const sy = dstH / viewBox.h;
  const scale = Math.min(sx, sy);
  const drawW = viewBox.w * scale;
  const drawH = viewBox.h * scale;
  const dx = (dstW - drawW) / 2 - viewBox.x * scale;
  const dy = (dstH - drawH) / 2 - viewBox.y * scale;
  return { scale, dx, dy };
}
