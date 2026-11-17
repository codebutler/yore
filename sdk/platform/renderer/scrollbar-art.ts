import { SCROLLBAR_CHEVRONS, SCROLLBAR_DEFAULTS } from "./scrollbar-defaults.ts";

/** Shared YoreUI arrow artwork for DOM and Gecko native scrollbars. */
export { SCROLLBAR_CHEVRONS };

/** One chevron as SVG text, stroked in `rgb`. */
export function scrollbarArrowSvg(rgb: readonly number[], path: string): string {
  const hex = rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("");
  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='#${hex}' stroke-width='${String(SCROLLBAR_DEFAULTS.arrowStroke)}' stroke-linecap='square' d='${path}'/></svg>`;
}

/** One chevron as a CSS `url()` with the SVG inline. */
export function scrollbarArrow(rgb: readonly number[], path: string): string {
  return `url("data:image/svg+xml;utf8,${scrollbarArrowSvg(rgb, path).replaceAll("#", "%23")}")`;
}
