// The desktop's pointer cursors: the pixelarticons pack
// (https://pixelarticons.com/free/svg-cursors/), vendored under
// img/cursors/pixelarticons/. Each toolkit cursor name maps to a file in
// `svg-cursor/` (produced by build-cursor-svgs.py, which caps the size at
// 24px: a CSS cursor is drawn at its file's intrinsic size), its hotspot in
// that space, and whether the pack has a `-dark` variant for the dark theme
// (black interior, white outline). Shapes without one are used in both.
//
// Plain JavaScript, like boot-look.js, so boot.js can install the cursors
// before any TypeScript loads (dom/cursor-sheet.js).

const DIR = "../../../img/cursors/pixelarticons/svg-cursor/";

/**
 * One cursor: its SVG file, its hotspot, and whether it has a dark variant.
 * @typedef {{ file: string, hotspot: number[], dark?: boolean }} CursorEntry
 */

/** @type {Readonly<Record<string, CursorEntry>>} */
export const CURSOR_SET = Object.freeze({
  default: { file: "default", hotspot: [4, 3], dark: true },
  pointer: { file: "pointer", hotspot: [8, 3], dark: true },
  text: { file: "text", hotspot: [10, 10] },
  crosshair: { file: "crosshair", hotspot: [10, 10] },
  move: { file: "move", hotspot: [10, 10] },
  "not-allowed": { file: "not-allowed", hotspot: [10, 10], dark: true },
  wait: { file: "wait", hotspot: [10, 10], dark: true },
  progress: { file: "wait", hotspot: [10, 10], dark: true },
  help: { file: "help", hotspot: [4, 3], dark: true },
  copy: { file: "copy", hotspot: [4, 3], dark: true },
  cell: { file: "default-alt", hotspot: [4, 3], dark: true },
  grab: { file: "grab", hotspot: [10, 10], dark: true },
  grabbing: { file: "grabbing", hotspot: [10, 10], dark: true },
  "zoom-in": { file: "zoom-in", hotspot: [8, 8], dark: true },
  "zoom-out": { file: "zoom-out", hotspot: [8, 8], dark: true },
  "col-resize": { file: "col-resize", hotspot: [10, 10] },
  "row-resize": { file: "row-resize", hotspot: [10, 10] },
  "ew-resize": { file: "ew-resize", hotspot: [10, 10] },
  "ns-resize": { file: "ns-resize", hotspot: [10, 10] },
  "nesw-resize": { file: "nesw-resize", hotspot: [10, 10] },
  "nwse-resize": { file: "nwse-resize", hotspot: [10, 10] },
  "n-resize": { file: "n-resize", hotspot: [10, 10] },
  "s-resize": { file: "s-resize", hotspot: [10, 10] },
  "e-resize": { file: "e-resize", hotspot: [10, 10] },
  "w-resize": { file: "w-resize", hotspot: [10, 10] },
  "ne-resize": { file: "ne-resize", hotspot: [10, 10] },
  "nw-resize": { file: "nw-resize", hotspot: [10, 10] },
  "se-resize": { file: "se-resize", hotspot: [10, 10] },
  "sw-resize": { file: "sw-resize", hotspot: [10, 10] },
});

/** The vendored SVG filename, shared by browser URLs and native loading.
 * @param {string} name
 * @param {string} scheme */
export function cursorSvgFile(name, scheme) {
  /** @type {Readonly<Record<string,CursorEntry|undefined>>} */
  const cursors = CURSOR_SET;
  const entry = cursors[name];
  if (!entry) throw new Error(`Unknown cursor: ${name}`);
  const file = scheme === "dark" && entry.dark ? `${entry.file}-dark` : entry.file;
  return `${file}.svg`;
}

/** The absolute URL of a cursor's image for a colour scheme.
 * @param {string} name
 * @param {string} scheme */
export function cursorImageUrl(name, scheme) {
  return new URL(`${DIR}${cursorSvgFile(name, scheme)}`, import.meta.url).href;
}
