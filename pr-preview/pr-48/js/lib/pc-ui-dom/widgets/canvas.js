// Canvas — DOM-only widget. Renders an HTML <canvas> with a reactive
// draw callback; signals read inside `draw` retrigger it via the
// renderer's createEffect (see renderer.js's writeCanvasDraw).

import { h } from "../renderer.js";

/** @param {any} props */
export function Canvas(props) {
  const variant = props.variant;
  const className = variant ? `pcui-canvas pcui-canvas--${variant}` : "pcui-canvas";
  return h("canvas", {
    width: props.width,
    height: props.height,
    draw: props.draw,
    class: className,
  });
}
