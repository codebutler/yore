import { FRAME_RESIZE_GRIP_MARKS } from "../frame-defaults.ts";
const resizeGrip = (scheme: "light" | "dark") => {
  const marks = FRAME_RESIZE_GRIP_MARKS;
  const { rgb, opacity } = marks[scheme];
  const stroke = `%23${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  return `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${String(marks.size)} ${String(marks.size)}'><path stroke='${stroke}' stroke-opacity='${String(opacity)}' stroke-width='${String(marks.strokeWidth)}' fill='none' d='${marks.path}'/></svg>")`;
};

/** Diagonal grip marks for the DOM resize handle. `light-dark()` picks the pair. */
export const FRAME_RESIZE_GRIP = {
  light: resizeGrip("light"),
  dark: resizeGrip("dark"),
} as const;
