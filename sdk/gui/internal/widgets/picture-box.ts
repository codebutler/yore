// PictureBox — a picture, a surface to draw on, and a container. The picture
// and the drawing are a face behind the box's children; a child placed at
// x, y measures from the box's top-left. Drawing is retained (what was drawn
// stays until `clear`) and double-buffered: calls that arrive one by one (a
// script's host calls) are committed once they pause, and at least every
// MAX_LATENCY_MS while a long loop draws, so a redraw never shows half-done.

import { Color } from "../../../std/color.ts";
import {
  EMPTY_DRAWING,
  draw,
  drawingPicture,
  drawingScene,
  type DrawCall,
  type Drawing,
} from "../drawing.ts";
import { Box } from "./box.ts";
import { Canvas, canvasModes, canvasPainting } from "./canvas.ts";
import { Image } from "./image.ts";
import { Framed } from "./framed.ts";
import { colorPaint, foregroundColor } from "./widget.ts";

const PAUSE_MS = 16;
const MAX_LATENCY_MS = 100;

/**
 * A picture, a surface to draw on and a container for other widgets. The
 * drawing calls use the pen (`penColor`, `penWidth`, `textSize`) unless given
 * a colour; `drawText` writes at the pen's position and moves it a line down.
 * `onPaint` asks for the drawing when the box is first laid out, whenever it
 * changes size, and on `refresh()`.
 *
 * @example
 * ```wren
 * import "gui/pictures" for PictureBox
 * import "std/color" for Color
 * var board = PictureBox.new()
 * board.line(0, 0, 40, 40).fillCircle(20, 20, 6, Color.accent).drawText("Hi")
 * System.print(board.penY) //> 57
 * ```
 *
 * @wren-control icon=wrench-picturebox size=160x120 min=10x10 omit=KeyDown,KeyUp,Focus,Blur event=Click
 * @wren-category Pictures
 * @wren-container
 */
export class PictureBox extends Framed {
  #picture: Image;
  #canvas: Canvas;
  #face: Box;
  #stretch = false;
  #bordered = true;
  #drawing: Drawing = EMPTY_DRAWING;
  #penColor: Color | null = null;
  #penWidth = 1;
  #textSize = 14;
  #size = { width: 1, height: 1 };
  #paint: (() => void)[] = [];
  #pending: ReturnType<typeof setTimeout> | null = null;
  #since = 0;
  #route: "unset" | "picture" | "scene" = "unset";

  /** Makes an empty picture box with a border. */
  constructor() {
    const picture = new Image().absolute().inset(0).fill().hidden(true);
    const canvas = canvasModes(new Canvas().absolute().inset(0).fill()).resolution("device");
    const face = new Box().absolute().inset(0).boxBorder().noPointer().children([picture, canvas]);
    super(face, new Box());
    this.#picture = picture;
    this.#canvas = canvas;
    this.#face = face;
    this.bordered(true);
    this.#canvas.onResize(({ id, width, height }) => {
      if (id !== this.#canvas.id) return;
      const next = {
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
      };
      if (next.width === this.#size.width && next.height === this.#size.height) return;
      this.#size = next;
      this.#commit();
      for (const fn of this.#paint) fn();
    });
    this.own(() => {
      if (this.#pending !== null) clearTimeout(this.#pending);
    });
  }

  /**
   * Shows a picture file behind the drawing (a `/Home/…` path; null: none).
   *
   * @wren-design row=path
   */
  picture(path: string | null): this {
    this.#picture.file(path).hidden(!path);
    return this;
  }

  /** The picture file shown, or null. */
  getPicture(): string | null {
    return this.#picture.getFile();
  }

  /**
   * Stretches the picture to fill the box (or, given false, fits it inside).
   *
   * @wren-design
   */
  stretch(value = true): this {
    this.#stretch = value;
    this.#picture.fit(value ? "fill" : "contain");
    return this;
  }

  /** Whether the picture is stretched to fill the box. */
  isStretched(): boolean {
    return this.#stretch;
  }

  /**
   * Draws a border around the box (or, given false, none).
   *
   * @wren-design
   */
  bordered(value = true): this {
    this.#bordered = value;
    this.#face.border(foregroundColor(value ? 0.5 : 0), 1);
    return this;
  }

  /** Whether the box has a border. */
  isBordered(): boolean {
    return this.#bordered;
  }

  /**
   * Sets the pen's colour (null: the theme's foreground).
   *
   * @wren-design
   */
  penColor(value: Color | null): this {
    this.#penColor = value;
    return this;
  }

  /** The pen's colour, or null for the theme's foreground. */
  getPenColor(): Color | null {
    return this.#penColor;
  }

  /**
   * Sets how wide lines, boxes and circles draw, in pixels (at least 1).
   *
   * @wren-design
   */
  penWidth(value: number): this {
    this.#penWidth = Math.max(1, value);
    return this;
  }

  /** How wide lines, boxes and circles draw, in pixels. */
  getPenWidth(): number {
    return this.#penWidth;
  }

  /**
   * Sets the size `drawText` writes at, in pixels (at least 6).
   *
   * @wren-design
   */
  textSize(value: number): this {
    this.#textSize = Math.max(6, value);
    return this;
  }

  /** The size `drawText` writes at, in pixels. */
  getTextSize(): number {
    return this.#textSize;
  }

  /** Sets where the next text goes, from the left, in pixels. */
  penX(value: number): this {
    this.#drawing = { ...this.#drawing, penX: value };
    return this;
  }

  /** Where the next text goes, from the left, in pixels. */
  getPenX(): number {
    return this.#drawing.penX;
  }

  /** Sets where the next text goes, from the top, in pixels. */
  penY(value: number): this {
    this.#drawing = { ...this.#drawing, penY: value };
    return this;
  }

  /** Where the next text goes, from the top, in pixels. */
  getPenY(): number {
    return this.#drawing.penY;
  }

  /** Clears everything drawn; the pen goes back to 0, 0. */
  clear(): this {
    return this.#draw({ kind: "clear" });
  }

  /** Draws a line (in the pen's colour, or the colour given); the pen moves to its end. */
  line(x1: number, y1: number, x2: number, y2: number, color?: Color): this {
    return this.#draw({ kind: "line", x1, y1, x2, y2, color });
  }

  /** Draws a rectangle's outline (in the pen's colour, or the colour given). */
  box(x: number, y: number, width: number, height: number, color?: Color): this {
    return this.#draw({ kind: "box", x, y, width, height, color });
  }

  /** Fills a rectangle (in the pen's colour, or the colour given). */
  fillBox(x: number, y: number, width: number, height: number, color?: Color): this {
    return this.#draw({ kind: "fillBox", x, y, width, height, color });
  }

  /** Draws a circle's outline around (x, y) (in the pen's colour, or the colour given). */
  circle(x: number, y: number, radius: number, color?: Color): this {
    return this.#draw({ kind: "circle", x, y, radius, color });
  }

  /** Fills a circle around (x, y) (in the pen's colour, or the colour given). */
  fillCircle(x: number, y: number, radius: number, color?: Color): this {
    return this.#draw({ kind: "fillCircle", x, y, radius, color });
  }

  /** Sets one pixel (in the pen's colour, or the colour given); the pen moves there. */
  point(x: number, y: number, color?: Color): this {
    return this.#draw({ kind: "point", x, y, color });
  }

  /** Writes text at the pen's position; the pen moves to the start of the next line. */
  drawText(text: string): this {
    return this.#draw({ kind: "text", text });
  }

  /** Asks for the drawing again (`onPaint`). */
  refresh(): this {
    for (const fn of this.#paint) fn();
    return this;
  }

  /**
   * The box needs its drawing: it was first laid out, changed size, or `refresh()` was called.
   *
   * @wren-design
   */
  onPaint(handler: () => void): this {
    this.#paint.push(handler);
    return this;
  }

  /** Lets the user use the box (or, given false, greys it and stops everything inside it). */
  override enabled(value = true): this {
    this.#face.opacity(value ? 1 : 0.5);
    return super.enabled(value);
  }

  #draw(call: DrawCall): this {
    this.#drawing = draw(this.#drawing, call, {
      color: this.#penColor,
      width: this.#penWidth,
      textSize: this.#textSize,
    });
    return this.#schedule();
  }

  #schedule(): this {
    const now = Date.now();
    this.#since ||= now;
    if (this.#pending !== null) clearTimeout(this.#pending);
    this.#pending = null;
    if (now - this.#since >= MAX_LATENCY_MS) this.#commit();
    else this.#pending = setTimeout(() => this.#commit(), PAUSE_MS);
    return this;
  }

  #commit(): void {
    if (this.#pending !== null) clearTimeout(this.#pending);
    this.#pending = null;
    this.#since = 0;
    if (this.lifecycle === "disposed") return;
    // In a program with a drawing thread the pen's drawing is a picture that
    // thread draws with its Painter; the choice is made once, mounted.
    if (this.#route === "unset" && this.#canvas.lifecycle === "mounted")
      this.#route = canvasPainting(this.#canvas).hasThread() ? "picture" : "scene";
    if (this.#route === "picture") {
      canvasPainting(this.#canvas).picture(drawingPicture(this.#drawing));
      return;
    }
    if (this.#route === "unset") return;
    const { width, height } = this.#size;
    canvasModes(this.#canvas).scene(
      drawingScene(this.#drawing, (c) => colorPaint(c ?? foregroundColor())),
      width,
      height,
    );
  }
}
