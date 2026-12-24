// The picture of a design note: the desktop's own snapshot, cut to the window,
// secrets blacked out, the marked thing outlined. Pure: pixels in, pixels out.

import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import type { NoteRect } from "./note.ts";

/** Seen on light and dark alike: a magenta line between two white ones. */
const MARK: readonly [number, number, number] = [255, 0, 128];
const HALO: readonly [number, number, number] = [255, 255, 255];
/** Desktop pixels kept around the window, so its edge shows. */
const MARGIN = 16;

type Rgb = readonly [number, number, number];
interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface NotePictureOptions {
  /** The snapshot's size in desktop pixels; its own pixels may be denser. */
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly target: NoteRect;
  /** The window to cut to; null keeps the whole screen. */
  readonly window: NoteRect | null;
  /** Blacked out, all of each. */
  readonly secrets: readonly NoteRect[];
}

export function notePicture(source: CanvasPixels, options: NotePictureOptions): CanvasPixels {
  const sx = source.width / options.logicalWidth;
  const sy = source.height / options.logicalHeight;
  const toPixels = (rect: NoteRect, grow = 0): Box => ({
    left: Math.floor((rect.x - grow) * sx),
    top: Math.floor((rect.y - grow) * sy),
    right: Math.ceil((rect.x + rect.width + grow) * sx),
    bottom: Math.ceil((rect.y + rect.height + grow) * sy),
  });
  const screen: Box = { left: 0, top: 0, right: source.width, bottom: source.height };
  const clip = (box: Box, to: Box): Box => ({
    left: Math.max(box.left, to.left),
    top: Math.max(box.top, to.top),
    right: Math.min(box.right, to.right),
    bottom: Math.min(box.bottom, to.bottom),
  });

  const target = toPixels(options.target);
  let cut = screen;
  if (options.window) {
    const frame = toPixels(options.window, MARGIN);
    const around = toPixels(options.target, MARGIN);
    const both = clip(
      {
        left: Math.min(frame.left, around.left),
        top: Math.min(frame.top, around.top),
        right: Math.max(frame.right, around.right),
        bottom: Math.max(frame.bottom, around.bottom),
      },
      screen,
    );
    // A window that is off the screen leaves nothing to cut to.
    if (both.right > both.left && both.bottom > both.top) cut = both;
  }

  const width = cut.right - cut.left;
  const height = cut.bottom - cut.top;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const from = ((cut.top + y) * source.width + cut.left) * 4;
    data.set(source.data.subarray(from, from + width * 4), y * width * 4);
  }
  // The picture is of the screen, and the screen is never see-through.
  for (let i = 3; i < data.length; i += 4) data[i] = 255;

  const fill = (box: Box, [r, g, b]: Rgb): void => {
    const { left, top, right, bottom } = clip(box, cut);
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const i = ((y - cut.top) * width + (x - cut.left)) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
      }
  };
  for (const secret of options.secrets) fill(toPixels(secret, 1), [0, 0, 0]);

  const line = Math.max(1, Math.round(sx));
  /** A frame `line` thick, `out` lines outside the target. */
  const frame = (out: number, color: Rgb): void => {
    const box: Box = {
      left: target.left - out * line,
      top: target.top - out * line,
      right: target.right + out * line,
      bottom: target.bottom + out * line,
    };
    fill({ ...box, bottom: box.top + line }, color);
    fill({ ...box, top: box.bottom - line }, color);
    fill({ ...box, right: box.left + line }, color);
    fill({ ...box, left: box.right - line }, color);
  };
  frame(1, HALO);
  frame(2, MARK);
  frame(3, MARK);
  frame(4, HALO);
  return { width, height, data };
}
