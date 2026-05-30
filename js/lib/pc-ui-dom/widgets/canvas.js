// Canvas — HTML <canvas>. Two modes:
//   1. Skia/draw mode: pass `draw: (skCanvas) => ...` and let the
//      renderer's writeCanvasDraw wire it up reactively.
//   2. Raw 2D mode: pass `ref: (el) => ...` to capture the element
//      and own the 2D-context lifecycle (paint app, sheet image
//      overlay, amp visualizer, cam filter pipeline).
//
// Either way the widget renders a real <canvas> with the standard
// pcui-canvas class + an optional variant modifier.

import { h } from "../renderer.js";

/**
 * @param {{
 *   width?: any, height?: any, draw?: any, variant?: string,
 *   className?: any, ref?: any,
 *   [k: string]: any,
 * }} props
 */
export function Canvas(props) {
  const { variant, className: extra, draw, ...rest } = props || {};
  const cls = ["pcui-canvas", variant && `pcui-canvas--${variant}`, extra]
    .filter(Boolean)
    .join(" ");
  return h("canvas", { ...rest, draw, class: cls });
}
