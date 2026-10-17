import { SCROLLBAR_CHEVRONS, SCROLLBAR_DEFAULTS } from "../scrollbar-defaults.ts";

/** Shared YoreUI arrow artwork for DOM and Gecko native scrollbars. */
export { SCROLLBAR_CHEVRONS };

export function scrollbarArrow(rgb: readonly number[], path: string): string {
  const hex = rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("");
  return `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23${hex}' stroke-width='${SCROLLBAR_DEFAULTS.arrowStroke}' stroke-linecap='square' d='${path}'/></svg>")`;
}
