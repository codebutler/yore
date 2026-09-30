/**
 * Drawing on a Canvas: the `Painter` a Paint event hands over, and the
 * `Paint` it draws with.
 *
 * A Canvas asks for its picture in its Paint event (when it is first shown,
 * when it changes size, when the theme changes, on `refresh()`, and every
 * frame while it animates), and the event's `painter` draws that picture
 * from nothing: `clear`, then shapes, text and transforms, immediate-mode.
 * A painter is only good during its Paint event.
 *
 * `Paint` is a value: every call that changes one gives a new paint, so a
 * paint made once can be kept and reused. Colours are `Color`s — a theme
 * colour is painted in the accent and mode the desktop has at that moment.
 *
 * In a Wren program the painter draws in the program's own thread, so a
 * picture of thousands of shapes costs no trips to the desktop.
 *
 * @example
 * ```wren
 * import "gui/drawing" for Paint
 * import "std/color" for Color
 * var grid = Paint.new().stroke(1).color(Color.accent).alpha(0.35)
 * System.print(grid.isStroke()) //> true
 * System.print(grid.getAlpha()) //> 0.35
 * ```
 *
 * @wren-service
 * @wren-thread vm
 */

import { Color } from "../std/color.ts";
import { Font } from "../std/font.ts";
import { drawingBackend, type PaintSpec } from "../platform/drawing/surfaces.ts";
import { providePainters } from "./internal/painters.ts";

/** Whether a paint fills shapes or strokes their outline. */
export type PaintStyle = "fill" | "stroke";
/** How a stroke's open ends are drawn. */
export type StrokeCap = "butt" | "round" | "square";
/** How a stroke turns a corner. */
export type StrokeJoin = "miter" | "round" | "bevel";

const DEFAULT_PAINT: PaintSpec = {
  color: "foreground",
  alpha: 1,
  mode: "fill",
  strokeWidth: 1,
  cap: "butt",
  join: "miter",
  antialias: true,
};

let paintOf: (spec: PaintSpec) => Paint;
let specOf: (paint: Paint) => PaintSpec;

function finite(value: number, what: string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`Paint: ${what} must be a number.`);
  return n;
}

/**
 * How a shape is drawn: its colour and opacity, fill or stroke, and the
 * stroke's width, ends and corners.
 *
 * A value: each call returns a new paint and leaves this one alone, so
 * keep the result (`var p = Paint.new().stroke(2)`).
 *
 * @wren-value
 */
export class Paint {
  private readonly spec: PaintSpec;

  static {
    paintOf = (spec) => Object.assign(Object.create(Paint.prototype) as Paint, { spec });
    specOf = (paint) => paint.spec;
  }

  /**
   * A paint that fills in the theme's foreground colour, fully opaque.
   *
   * @example
   * ```wren
   * import "gui/drawing" for Paint
   * System.print(Paint.new().isStroke()) //> false
   * ```
   *
   * @example
   * ```ts
   * import { Paint } from "../../sdk/gui/drawing.ts";
   * import { Color } from "../../sdk/std/color.ts";
   * const outline = new Paint().stroke(2).color(Color.accent);
   * ```
   */
  constructor() {
    this.spec = DEFAULT_PAINT;
  }

  /**
   * This paint in another colour (a theme colour follows the desktop).
   *
   * @example
   * ```wren
   * import "gui/drawing" for Paint
   * import "std/color" for Color
   * System.print(Paint.new().color(Color.danger).getColor()) //> danger
   * ```
   */
  color(color: Color): Paint {
    return paintOf({ ...this.spec, color: color.toString() });
  }

  /** This paint at an opacity from 0 (invisible) to 1 (solid). */
  alpha(alpha: number): Paint {
    return paintOf({ ...this.spec, alpha: Math.max(0, Math.min(1, finite(alpha, "alpha"))) });
  }

  /** This paint filling shapes (the default). */
  fill(): Paint {
    return paintOf({ ...this.spec, mode: "fill" });
  }

  /**
   * This paint stroking outlines, width pixels wide (1 unless given).
   *
   * @example
   * ```wren
   * import "gui/drawing" for Paint
   * System.print(Paint.new().stroke(3).getStrokeWidth()) //> 3
   * ```
   */
  stroke(width = 1): Paint {
    return paintOf({
      ...this.spec,
      mode: "stroke",
      strokeWidth: Math.max(0, finite(width, "stroke width")),
    });
  }

  /** This paint with open stroke ends drawn "butt" (flat, the default), "round" or "square". */
  cap(cap: StrokeCap): Paint {
    return paintOf({ ...this.spec, cap });
  }

  /** This paint with stroke corners drawn "miter" (sharp, the default), "round" or "bevel". */
  join(join: StrokeJoin): Paint {
    return paintOf({ ...this.spec, join });
  }

  /** This paint with smoothed edges (the default), or, given false, hard pixel edges. */
  antialias(on = true): Paint {
    return paintOf({ ...this.spec, antialias: on === true });
  }

  /** The colour this paint draws in. */
  getColor(): Color {
    return Color.parse(this.spec.color) ?? Color.foreground;
  }

  /** The opacity this paint draws at, 0 to 1. */
  getAlpha(): number {
    return this.spec.alpha;
  }

  /** true when this paint strokes outlines instead of filling shapes. */
  isStroke(): boolean {
    return this.spec.mode === "stroke";
  }

  /** How wide this paint strokes, in pixels. */
  getStrokeWidth(): number {
    return this.spec.strokeWidth;
  }

  /** Whether other draws exactly as this paint does. */
  equals(other: Paint): boolean {
    return JSON.stringify(other.spec) === JSON.stringify(this.spec);
  }
}

function fontSpec(font: Font | undefined) {
  if (!font) return null;
  return {
    name: font.name,
    size: font.size,
    bold: font.bold,
    italic: font.italic,
    underline: font.underline,
  };
}

/**
 * What a Canvas's Paint event draws with: one frame of the canvas's picture.
 *
 * Coordinates are pixels from the canvas's top-left; `width` and `height`
 * are its size now. Transforms (`translate`, `rotate`, `scale`) apply to
 * everything drawn after them, until the `restore` that matches the `save`
 * before them. A painter is only good during its Paint event: the frame
 * ends when the event does.
 *
 * @wren-value
 */
export class Painter {
  /** The canvas's width, in pixels. */
  readonly width: number;
  /** The canvas's height, in pixels. */
  readonly height: number;
  /** Device pixels per pixel on the screen the canvas is on (2 on a HiDPI screen). */
  readonly density: number;
  private readonly surface: number;
  private readonly frame: number;

  static {
    providePainters(
      (surface, frame, width, height, density) =>
        new Painter(surface, frame, width, height, density),
    );
  }

  private constructor(
    surface: number,
    frame: number,
    width: number,
    height: number,
    density: number,
  ) {
    this.surface = surface;
    this.frame = frame;
    this.width = width;
    this.height = height;
    this.density = density;
  }

  private draw() {
    return drawingBackend(this.surface, this.frame);
  }

  /**
   * Fills the whole canvas with color, or makes it transparent (the canvas's background shows through) when given none.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Canvas
   * import "std/color" for Color
   * var canvas = Canvas.new()
   * canvas.onPaint {|e| e.painter.clear(Color.window) }
   * ```
   */
  clear(color?: Color): void {
    this.draw().clear(color ? color.toString() : null);
  }

  /** Draws a rectangle with its top-left at x, y. */
  drawRect(x: number, y: number, width: number, height: number, paint: Paint): void {
    this.draw().drawRect(x, y, width, height, specOf(paint));
  }

  /**
   * Draws a circle around x, y.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Canvas
   * import "gui/drawing" for Paint
   * import "std/color" for Color
   * var dot = Paint.new().color(Color.accent)
   * Canvas.new().onPaint {|e| e.painter.drawCircle(e.painter.width / 2, e.painter.height / 2, 20, dot) }
   * ```
   */
  drawCircle(x: number, y: number, radius: number, paint: Paint): void {
    this.draw().drawCircle(x, y, radius, specOf(paint));
  }

  /** Draws a line from x0, y0 to x1, y1 (a filling paint draws it one pixel wide). */
  drawLine(x0: number, y0: number, x1: number, y1: number, paint: Paint): void {
    this.draw().drawLine(x0, y0, x1, y1, specOf(paint));
  }

  /** Draws text with its baseline starting at x, y, in font (the desktop's UI font unless given). */
  drawText(text: string, x: number, y: number, paint: Paint, font?: Font): void {
    this.draw().drawText(String(text), x, y, specOf(paint), fontSpec(font));
  }

  /** Remembers the current transform, until the matching `restore`. */
  save(): void {
    this.draw().save();
  }

  /** Goes back to the transform the matching `save` remembered. */
  restore(): void {
    this.draw().restore();
  }

  /** Moves everything drawn after this by dx, dy. */
  translate(dx: number, dy: number): void {
    this.draw().translate(dx, dy);
  }

  /** Turns everything drawn after this by degrees, clockwise, around the current origin. */
  rotate(degrees: number): void {
    this.draw().rotate(degrees);
  }

  /** Scales everything drawn after this by sx across and sy down (sy is sx unless given). */
  scale(sx: number, sy?: number): void {
    this.draw().scale(sx, sy ?? sx);
  }
}
