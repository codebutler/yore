/** Shared YoreUI arrow artwork for DOM and Gecko native scrollbars. */
export const SCROLLBAR_CHEVRONS = {
  up: "M 5 9 L 8 6 L 11 9",
  down: "M 5 7 L 8 10 L 11 7",
  left: "M 9 5 L 6 8 L 9 11",
  right: "M 7 5 L 10 8 L 7 11",
} as const;

export function scrollbarArrow(rgb: readonly number[], path: string): string {
  const hex = rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("");
  return `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'><path fill='none' stroke='%23${hex}' stroke-width='1.3' stroke-linecap='square' d='${path}'/></svg>")`;
}
