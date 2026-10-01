// Shape — a drawn figure: a rectangle, square, oval, circle or a rounded one,
// with a fill and an outline, painted at the widget's own size (shape-geom.ts)
// so it looks the same wherever it is laid out, printed or previewed.

import { Color } from "../../../std/color.ts";
import type { CanvasPrimitive } from "../../../platform/renderer/types.ts";
import type { PictureCommand } from "../../../platform/drawing/surfaces.ts";
import { shapePicture, shapeScene, type ShapeFigure } from "../shape-geom.ts";
import { Drawn } from "./drawn.ts";
import { colorPaint } from "./widget.ts";

export type { ShapeFigure } from "../shape-geom.ts";

/**
 * A drawn figure — rectangle, square, oval, circle, or a rounded rectangle or
 * square — with a fill and an outline. The square kinds are centred in the
 * widget's box; the outline is drawn inside it.
 *
 * @example
 * ```wren
 * import "gui/pictures" for Shape
 * import "std/color" for Color
 * var dot = Shape.new("circle").fillColor(Color.accent).strokeWidth(2)
 * System.print(dot.figure) //> circle
 * ```
 *
 * @wren-control icon=wrench-shape size=80x60 min=4x4 omit=enabled,background,foreground,font,tooltip,Click,DoubleClick,MouseDown,MouseUp,MouseMove,KeyDown,KeyUp,Focus,Blur
 * @wren-category Pictures
 */
export class Shape extends Drawn {
  #figure: ShapeFigure;
  #fill: Color | null = null;
  #stroke: Color | null = Color.foreground;
  #strokeWidth = 1;

  /** Makes a shape of that figure (a rectangle by default). */
  constructor(figure: ShapeFigure = "rectangle") {
    super();
    this.#figure = figure;
    this.repaint();
  }

  /**
   * Sets the figure drawn.
   *
   * @wren-design
   */
  figure(value: ShapeFigure): this {
    this.#figure = value;
    return this.repaint();
  }

  /** The figure drawn. */
  getFigure(): ShapeFigure {
    return this.#figure;
  }

  /**
   * Fills the inside with a colour (null: the inside stays transparent).
   *
   * @wren-design
   */
  fillColor(value: Color | null): this {
    this.#fill = value;
    return this.repaint();
  }

  /** The inside's colour, or null when it is transparent. */
  getFillColor(): Color | null {
    return this.#fill;
  }

  /**
   * Sets the outline's colour (null: no outline).
   *
   * @wren-design
   */
  strokeColor(value: Color | null): this {
    this.#stroke = value;
    return this.repaint();
  }

  /** The outline's colour, or null when there is none. */
  getStrokeColor(): Color | null {
    return this.#stroke;
  }

  /**
   * Sets the outline's width, in pixels (at least 1).
   *
   * @wren-design
   */
  strokeWidth(value: number): this {
    this.#strokeWidth = Math.max(1, value);
    return this.repaint();
  }

  /** The outline's width, in pixels. */
  getStrokeWidth(): number {
    return this.#strokeWidth;
  }

  protected picture(width: number, height: number): PictureCommand[] {
    return shapePicture(
      {
        shape: this.#figure,
        fill: this.#fill?.toString() ?? null,
        border: this.#stroke?.toString() ?? null,
        borderWidth: this.#strokeWidth,
      },
      width,
      height,
    );
  }

  protected scene(width: number, height: number): CanvasPrimitive[] {
    return shapeScene(
      {
        shape: this.#figure,
        fill: this.#fill ? colorPaint(this.#fill) : null,
        border: this.#stroke ? colorPaint(this.#stroke) : null,
        borderWidth: this.#strokeWidth,
      },
      width,
      height,
    );
  }
}
