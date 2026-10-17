// Yore's named pointer cursors as images: the pixelarticons SVG for each
// toolkit cursor name (img/cursors/pixelarticons/svg-cursor/) and its
// hotspot, for the light theme. A host that paints its own pointer (the
// headless native recorder) reads them here; the DOM backend's cursors.css
// must agree, which dom/cursor-images.test.ts checks.

/** A cursor image: its file under svg-cursor/ and its hotspot in pixels. */
export interface CursorImage {
  readonly file: string;
  readonly hotspot: readonly [number, number];
}

/** Every named cursor the desktop uses, by toolkit cursor name. */
export const CURSOR_IMAGES: Readonly<Record<string, CursorImage>> = Object.freeze({
  default: { file: "default.svg", hotspot: [4, 3] },
  pointer: { file: "pointer.svg", hotspot: [8, 3] },
  text: { file: "text.svg", hotspot: [10, 10] },
  crosshair: { file: "crosshair.svg", hotspot: [10, 10] },
  move: { file: "move.svg", hotspot: [10, 10] },
  "not-allowed": { file: "not-allowed.svg", hotspot: [10, 10] },
  wait: { file: "wait.svg", hotspot: [10, 10] },
  progress: { file: "wait.svg", hotspot: [10, 10] },
  help: { file: "help.svg", hotspot: [4, 3] },
  copy: { file: "copy.svg", hotspot: [4, 3] },
  cell: { file: "default-alt.svg", hotspot: [4, 3] },
  grab: { file: "grab.svg", hotspot: [10, 10] },
  grabbing: { file: "grabbing.svg", hotspot: [10, 10] },
  "zoom-in": { file: "zoom-in.svg", hotspot: [8, 8] },
  "zoom-out": { file: "zoom-out.svg", hotspot: [8, 8] },
  "col-resize": { file: "col-resize.svg", hotspot: [10, 10] },
  "row-resize": { file: "row-resize.svg", hotspot: [10, 10] },
  "ew-resize": { file: "ew-resize.svg", hotspot: [10, 10] },
  "ns-resize": { file: "ns-resize.svg", hotspot: [10, 10] },
  "nesw-resize": { file: "nesw-resize.svg", hotspot: [10, 10] },
  "nwse-resize": { file: "nwse-resize.svg", hotspot: [10, 10] },
  "n-resize": { file: "n-resize.svg", hotspot: [10, 10] },
  "s-resize": { file: "s-resize.svg", hotspot: [10, 10] },
  "e-resize": { file: "e-resize.svg", hotspot: [10, 10] },
  "w-resize": { file: "w-resize.svg", hotspot: [10, 10] },
  "ne-resize": { file: "ne-resize.svg", hotspot: [10, 10] },
  "nw-resize": { file: "nw-resize.svg", hotspot: [10, 10] },
  "se-resize": { file: "se-resize.svg", hotspot: [10, 10] },
  "sw-resize": { file: "sw-resize.svg", hotspot: [10, 10] },
});

/** The repository path of a cursor image's SVG. */
export function cursorImagePath(image: CursorImage): string {
  return `img/cursors/pixelarticons/svg-cursor/${image.file}`;
}
