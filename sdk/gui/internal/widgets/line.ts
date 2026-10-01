// Line — a line across the widget's box, painted as a closed Canvas scene
// (shape-geom.ts) at the widget's own size.

import { Color } from "../../../std/color.ts";
import type { CanvasPrimitive } from "../../../platform/renderer/types.ts";
import { lineScene, type LineLook } from "../shape-geom.ts";
import { Drawn } from "./drawn.ts";
import { colorPaint } from "./widget.ts";

/** Which way a Line crosses its box. */
export type LineDirection = LineLook["direction"];

/**
 * A line across the widget's box: horizontal, vertical, or diagonal down
 * (top left to bottom right) or up (bottom left to top right).
 *
 * @example
 * ```wren
 * import "gui/pictures" for Line
 * var rule = Line.new("horizontal").strokeWidth(2)
 * System.print(rule.direction) //> horizontal
 * ```
 *
 * @wren-control icon=wrench-line size=100x10 min=2x2 omit=enabled,background,foreground,font,tooltip,Click,DoubleClick,MouseDown,MouseUp,MouseMove,KeyDown,KeyUp,Focus,Blur
 * @wren-category Pictures
 */
export class Line extends Drawn {
  #direction: LineDirection;
  #stroke: Color = Color.foreground;
  #strokeWidth = 1;

  /** Makes a line that crosses its box that way (horizontally by default). */
  constructor(direction: LineDirection = "horizontal") {
    super();
    this.#direction = direction;
    this.repaint();
  }

  /**
   * Sets which way the line crosses its box.
   *
   * @wren-design
   */
  direction(value: LineDirection): this {
    this.#direction = value;
    return this.repaint();
  }

  /** Which way the line crosses its box. */
  getDirection(): LineDirection {
    return this.#direction;
  }

  /**
   * Sets the line's colour.
   *
   * @wren-design
   */
  strokeColor(value: Color): this {
    this.#stroke = value;
    return this.repaint();
  }

  /** The line's colour. */
  getStrokeColor(): Color {
    return this.#stroke;
  }

  /**
   * Sets the line's width, in pixels (at least 1).
   *
   * @wren-design
   */
  strokeWidth(value: number): this {
    this.#strokeWidth = Math.max(1, value);
    return this.repaint();
  }

  /** The line's width, in pixels. */
  getStrokeWidth(): number {
    return this.#strokeWidth;
  }

  protected scene(width: number, height: number): CanvasPrimitive[] {
    return lineScene(
      { direction: this.#direction, color: colorPaint(this.#stroke), width: this.#strokeWidth },
      width,
      height,
    );
  }
}
