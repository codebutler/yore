// The painter-worker side of a toy game (G5): its frames, and the few
// conveniences every toy draws with. A game's `<name>-worker.ts` calls
// `drawToyFrames(draw)`; the page's `host.paint(frame)` posts each frame, and
// `draw(painter, frame)` draws it — the game's own drawing code, with the
// Painter (sdk/gui/drawing.ts). Imports nothing that needs a page, so it
// loads in a worker.

import { workerCanvas } from "../../gui/drawing-worker.ts";
import { Paint, type Painter } from "../../gui/drawing.ts";
import { Color } from "../../std/color.ts";
import { Font } from "../../std/font.ts";

/** Draws each frame the page posts (`host.paint`), on a cleared canvas;
 *  nothing until the first one arrives. `F` is the game's own frame shape. */
// The type parameter ties the caller's frame protocol to the worker message callback.
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
export function drawToyFrames<F>(draw: (painter: Painter, frame: F) => void): void {
  let frame: F | null = null;
  workerCanvas()
    .onMessage((data) => {
      frame = data as F;
    })
    .onPaint(({ painter }) => {
      painter.clear();
      if (frame !== null) draw(painter, frame);
    });
}

const hex = (n: number) =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");

/** The colour r, g, b (0–255). */
export function rgb(r: number, g: number, b: number): Color {
  return Color.hex(`#${hex(r)}${hex(g)}${hex(b)}`);
}

/** A fill in r, g, b, at alpha. */
export function fillRgb(r: number, g: number, b: number, alpha = 1): Paint {
  return new Paint().color(rgb(r, g, b)).alpha(alpha);
}

/** A stroke `width` wide in r, g, b, at alpha. */
export function strokeRgb(r: number, g: number, b: number, alpha = 1, width = 1): Paint {
  return new Paint()
    .stroke(width)
    .color(rgb(r, g, b))
    .alpha(alpha);
}

/** A rectangle as the toys draw one: filled, and stroked with its outline
 *  moved half the stroke's width down and right (as the old scene stroked
 *  it), so a 1px border lands on whole pixels. */
export function toyRect(
  p: Painter,
  x: number,
  y: number,
  width: number,
  height: number,
  fill: Paint | null,
  stroke: Paint | null = null,
  strokeWidth = 1,
): void {
  if (fill) p.drawRect(x, y, width, height, fill);
  if (stroke) p.drawRect(x + strokeWidth / 2, y + strokeWidth / 2, width, height, stroke);
}

export interface ToyTextOptions {
  readonly size: number;
  /** Where x is: the text's left (default), centre or right. */
  readonly align?: "left" | "center" | "right";
  /** Where y is: the baseline (default), the middle of the letters, or
   *  their top. */
  readonly baseline?: "alphabetic" | "middle" | "top";
  /** Bold (VT323 has no bold cut: the Painter emboldens it). */
  readonly bold?: boolean;
  /** The face (the desktop's UI face, VT323, by default — what the toys'
   *  old scene text drew in: its "display" family was VT323). */
  readonly face?: string;
}

const fontOf = (options: ToyTextOptions) =>
  new Font(options.face ?? "", options.size, options.bold === true);

/** How wide text is, in the font `options` names. */
export function toyTextWidth(p: Painter, text: string, options: ToyTextOptions): number {
  return p.measureText(text, fontOf(options));
}

/** Draws text placed as the toy games place it. */
export function toyText(
  p: Painter,
  text: string,
  x: number,
  y: number,
  paint: Paint,
  options: ToyTextOptions,
): void {
  const font = fontOf(options);
  const width = options.align && options.align !== "left" ? p.measureText(text, font) : 0;
  const left =
    options.align === "center" ? x - width / 2 : options.align === "right" ? x - width : x;
  const ascent = options.baseline && options.baseline !== "alphabetic" ? p.textAscent(font) : 0;
  const baseline =
    options.baseline === "top"
      ? y + ascent
      : options.baseline === "middle"
        ? y + ascent - options.size / 2
        : y;
  p.drawText(text, left, baseline, paint, font);
}
