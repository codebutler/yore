// Canvas — DOM-only widget. Returns a primitive with kind "canvas"
// that the DOM walker renders as a real <canvas> element + reactive
// draw callback. The canvas backend exports a no-op stub (apps using
// Canvas are DOM-only by nature — they need a 2D context).

/** @param {any} props */
export function Canvas(props) {
  // `variant` lets apps target this canvas from their stylesheet
  // (e.g. .pcui-canvas--clock-face). Pass through as a className.
  const variant = props.variant;
  const className = variant ? `pcui-canvas pcui-canvas--${variant}` : "pcui-canvas";
  return {
    kind: "canvas",
    width: props.width,
    height: props.height,
    draw: props.draw,
    className,
  };
}
