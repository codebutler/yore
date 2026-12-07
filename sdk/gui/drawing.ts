/**
 * Drawing on a Canvas: the `Painter` a Paint event hands over, the `Paint`
 * it draws with, and the paths, gradients, path effects and filters a paint
 * or a shape is made of.
 *
 * A Canvas asks for its picture in its Paint event (when it is first shown,
 * when it changes size, when the theme changes, on `refresh()`, and every
 * frame while it animates), and the event's `painter` draws that picture
 * from nothing: `clear`, then shapes, text and transforms, immediate-mode.
 * A painter is only good during its Paint event.
 *
 * `Paint`, `Gradient`, `Dash`, `Corner`, `Blur`, `Shadow`, `Bounds`,
 * `Corners` and `Border` are values: every call that changes one gives a
 * new one, so a value made once can be kept and reused. A `Path` is built
 * up in place and freezes the first time it is drawn (`copy()` it to change
 * it). Colours are `Color`s — a theme colour is painted in the accent and
 * mode the desktop has at that moment. Nothing here is ever freed by hand.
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

import { explicitTrue, numericValue, textValue } from "./internal/coercion.ts";
import { Color } from "../std/color.ts";
import { Font } from "../std/font.ts";
import {
  drawingBackend,
  PATH_VERBS,
  type CornerRadii,
  type FilterSpec,
  type PaintSpec,
  type PathEffectSpec,
  type PathSpec,
  type ShaderSpec,
} from "../platform/drawing/surfaces.ts";
import { imageSize } from "../platform/drawing/image-size.ts";
import { providePainters } from "./internal/painters.ts";

/** Whether a paint fills shapes or strokes their outline. */
export type PaintStyle = "fill" | "stroke";
/** How a stroke's open ends are drawn. */
export type StrokeCap = "butt" | "round" | "square";
/** How a stroke turns a corner. */
export type StrokeJoin = "miter" | "round" | "bevel";
/** How a paint's colour combines with what is already drawn. */
export type BlendMode =
  | "clear"
  | "source"
  | "destination"
  | "sourceOver"
  | "destinationOver"
  | "sourceIn"
  | "destinationIn"
  | "sourceOut"
  | "destinationOut"
  | "sourceAtop"
  | "destinationAtop"
  | "xor"
  | "plus"
  | "modulate"
  | "screen"
  | "overlay"
  | "darken"
  | "lighten"
  | "colorDodge"
  | "colorBurn"
  | "hardLight"
  | "softLight"
  | "difference"
  | "exclusion"
  | "multiply"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";
/** How a gradient carries on past its ends. */
export type TileMode = "clamp" | "repeat" | "mirror" | "decal";
/** Which parts of a path that crosses itself are inside. */
export type FillRule = "winding" | "evenOdd";
/** How `drawPoints` joins its points. */
export type PointMode = "points" | "lines" | "polygon";

function finite(value: number, what: string): number {
  const n = numericValue(value);
  if (!Number.isFinite(n)) throw new Error(`${what} must be a number.`);
  return n;
}

function numbers(values: readonly number[], what: string): number[] {
  return values.map((v) => finite(v, what));
}

// ── Values that describe a paint ─────────────────────────────────────────

let gradientSpec: (g: Gradient) => ShaderSpec;
let gradientOf: (spec: ShaderSpec) => Gradient;

/**
 * Colours blended along a line, around a centre or across a circle, or mixed in a halftone: a paint's shader (`paint.shader(…)`).
 *
 * `stops` are where each colour sits, 0 to 1 (spread evenly when not
 * given); `tile` says what happens past the ends.
 *
 * @example
 * ```wren
 * import "gui/drawing" for Gradient, Paint
 * import "std/color" for Color
 * var sky = Gradient.linear(0, 0, 0, 100, [Color.accent, Color.window])
 * var glow = Paint.new().shader(sky)
 * System.print(glow.getAlpha()) //> 1
 * ```
 *
 * @wren-value
 */
export class Gradient {
  private readonly spec: ShaderSpec;

  static {
    gradientSpec = (g) => g.spec;
    gradientOf = (spec) => new Gradient(spec);
  }

  private constructor(spec: ShaderSpec) {
    this.spec = spec;
  }

  /** Colours along the line from x0, y0 to x1, y1. */
  static linear(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    colors: Color[],
    stops?: number[],
    tile: TileMode = "clamp",
  ): Gradient {
    return gradientOf({
      kind: "linear",
      x0: finite(x0, "x0"),
      y0: finite(y0, "y0"),
      x1: finite(x1, "x1"),
      y1: finite(y1, "y1"),
      ...stopsOf(colors, stops),
      tile,
    });
  }

  /** Colours in rings out from cx, cy to radius. */
  static radial(
    cx: number,
    cy: number,
    radius: number,
    colors: Color[],
    stops?: number[],
    tile: TileMode = "clamp",
  ): Gradient {
    return gradientOf({
      kind: "radial",
      cx: finite(cx, "cx"),
      cy: finite(cy, "cy"),
      radius: finite(radius, "radius"),
      ...stopsOf(colors, stops),
      tile,
    });
  }

  /**
   * Colours swept around cx, cy, from the start angle to the end angle in degrees (0 is to the right, a full turn unless given).
   *
   * @example
   * ```wren
   * import "gui/drawing" for Gradient
   * import "std/color" for Color
   * var wheel = Gradient.sweep(50, 50, [Color.red, Color.yellow, Color.green, Color.blue, Color.red])
   * ```
   */
  static sweep(
    cx: number,
    cy: number,
    colors: Color[],
    stops?: number[],
    start = 0,
    end = 360,
  ): Gradient {
    return gradientOf({
      kind: "sweep",
      cx: finite(cx, "cx"),
      cy: finite(cy, "cy"),
      start: finite(start, "start"),
      end: finite(end, "end"),
      ...stopsOf(colors, stops),
      tile: "clamp",
    });
  }

  /** Colours between two circles: the one at x0, y0 of radius r0 and the one at x1, y1 of radius r1. */
  static conical(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
    colors: Color[],
    stops?: number[],
    tile: TileMode = "clamp",
  ): Gradient {
    return gradientOf({
      kind: "conical",
      x0: finite(x0, "x0"),
      y0: finite(y0, "y0"),
      r0: finite(r0, "r0"),
      x1: finite(x1, "x1"),
      y1: finite(y1, "y1"),
      r1: finite(r1, "r1"),
      ...stopsOf(colors, stops),
      tile,
    });
  }

  /**
   * Two colours mixed in a 4×4 ordered-dither halftone: `color` on `density` (0 to 1) of the pixels, `surface` (clear unless given) on the rest, one cell per pixel.
   *
   * The pattern is the classic Bayer halftone of a one-bit screen, fixed to
   * the canvas's pixels rather than to the shape, so neighbouring shapes'
   * dots line up.
   *
   * @example
   * ```wren
   * import "gui/drawing" for Gradient, Paint
   * import "std/color" for Color
   * var shade = Paint.new().shader(Gradient.halftone(Color.accent, 0.5, Color.window))
   * System.print(shade.getAlpha()) //> 1
   * ```
   */
  static halftone(color: Color, density: number, surface?: Color): Gradient {
    return gradientOf({
      kind: "halftone",
      color: color.toString(),
      surface: surface ? surface.toString() : null,
      density: Math.max(0, Math.min(1, finite(density, "density"))),
    });
  }
}

function stopsOf(colors: readonly Color[], stops: readonly number[] | undefined) {
  if (colors.length < 2) throw new Error("Gradient: give at least two colours.");
  if (stops && stops.length !== colors.length)
    throw new Error("Gradient: give one stop for each colour.");
  return {
    colors: colors.map((c) => c.toString()),
    stops: stops ? numbers(stops, "a stop") : null,
  };
}

let effectSpec: (e: PathEffect) => PathEffectSpec;

/**
 * What happens to a shape's outline before it is drawn: dashes (`Dash`) or rounded corners (`Corner`).
 *
 * @wren-value
 */
export class PathEffect {
  protected readonly spec: PathEffectSpec;

  static {
    effectSpec = (e) => e.spec;
  }

  protected constructor(spec: PathEffectSpec) {
    this.spec = spec;
  }
}

/**
 * Dashes along an outline: on, off, on, off… in pixels, starting phase pixels in.
 *
 * @example
 * ```wren
 * import "gui/drawing" for Dash, Paint
 * var dashed = Paint.new().stroke(2).pathEffect(Dash.new([6, 3]))
 * ```
 *
 * @wren-value
 */
export class Dash extends PathEffect {
  /** Dashes of the lengths given, on and off in turn. */
  constructor(intervals: number[], phase = 0) {
    if (intervals.length < 2 || intervals.length % 2)
      throw new Error("Dash: give an even number of lengths, on and off.");
    super({ kind: "dash", intervals: numbers(intervals, "a dash"), phase: finite(phase, "phase") });
  }
}

/**
 * Every sharp corner of an outline rounded to radius pixels.
 *
 * @wren-value
 */
export class Corner extends PathEffect {
  /** Corners rounded to radius pixels. */
  constructor(radius: number) {
    super({ kind: "corner", radius: Math.max(0, finite(radius, "radius")) });
  }
}

let filterSpec: (f: Filter) => FilterSpec;

/**
 * A blur or a shadow a paint puts on what it draws (`Blur`, `Shadow`).
 *
 * @wren-value
 */
export class Filter {
  protected readonly spec: FilterSpec;

  static {
    filterSpec = (f) => f.spec;
  }

  protected constructor(spec: FilterSpec) {
    this.spec = spec;
  }
}

/**
 * A soft blur, sigma pixels wide — a glow as a paint's `maskFilter`, a blur of everything as its `imageFilter`.
 *
 * @example
 * ```wren
 * import "gui/drawing" for Blur, Paint
 * import "std/color" for Color
 * var glow = Paint.new().stroke(3).color(Color.accent).maskFilter(Blur.new(4))
 * ```
 *
 * @wren-value
 */
export class Blur extends Filter {
  /** A blur sigma pixels wide. */
  constructor(sigma: number) {
    super({ kind: "blur", sigma: Math.max(0, finite(sigma, "sigma")) });
  }
}

/**
 * A drop shadow dx, dy away, blurred sigma pixels, in color — under the shape, or alone when only is true.
 *
 * @wren-value
 */
export class Shadow extends Filter {
  /** A shadow offset by dx, dy. */
  constructor(dx: number, dy: number, sigma: number, color: Color, only = false) {
    super({
      kind: "shadow",
      dx: finite(dx, "dx"),
      dy: finite(dy, "dy"),
      sigma: Math.max(0, finite(sigma, "sigma")),
      color: color.toString(),
      only: explicitTrue(only),
    });
  }
}

// ── Paint ────────────────────────────────────────────────────────────────

const DEFAULT_PAINT: PaintSpec = {
  color: "foreground",
  alpha: 1,
  mode: "fill",
  strokeWidth: 1,
  cap: "butt",
  join: "miter",
  miter: 4,
  antialias: true,
  blend: "sourceOver",
  shader: null,
  pathEffect: null,
  maskFilter: null,
  imageFilter: null,
};

let paintOf: (spec: PaintSpec) => Paint;
let specOf: (paint: Paint) => PaintSpec;

/**
 * How a shape is drawn: its colour or shader and opacity, fill or stroke, the stroke's width, ends and corners, how it blends, and any path effect or filter.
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

  private with(patch: Partial<PaintSpec>): Paint {
    return paintOf({ ...this.spec, ...patch });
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
    return this.with({ color: color.toString() });
  }

  /** This paint at an opacity from 0 (invisible) to 1 (solid). */
  alpha(alpha: number): Paint {
    return this.with({ alpha: Math.max(0, Math.min(1, finite(alpha, "alpha"))) });
  }

  /** This paint filling shapes (the default). */
  fill(): Paint {
    return this.with({ mode: "fill" });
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
    return this.with({ mode: "stroke", strokeWidth: Math.max(0, finite(width, "stroke width")) });
  }

  /** This paint with open stroke ends drawn "butt" (flat, the default), "round" or "square". */
  cap(cap: StrokeCap): Paint {
    return this.with({ cap });
  }

  /** This paint with stroke corners drawn "miter" (sharp, the default), "round" or "bevel". */
  join(join: StrokeJoin): Paint {
    return this.with({ join });
  }

  /** This paint with sharp corners cut to a bevel once they are longer than limit stroke widths (4 unless changed). */
  miter(limit: number): Paint {
    return this.with({ miter: Math.max(0, finite(limit, "miter limit")) });
  }

  /** This paint with smoothed edges (the default), or, given false, hard pixel edges. */
  antialias(on = true): Paint {
    return this.with({ antialias: explicitTrue(on) });
  }

  /** This paint combining with what is already drawn by mode ("sourceOver", the default, paints over it). */
  blendMode(mode: BlendMode): Paint {
    return this.with({ blend: mode });
  }

  /** This paint drawing a gradient instead of its colour (its alpha still applies), or, given null, its colour again. */
  shader(gradient: Gradient | null): Paint {
    return this.with({ shader: gradient ? gradientSpec(gradient) : null });
  }

  /** This paint changing each outline it draws first (dashes, rounded corners), or, given null, not. */
  pathEffect(effect: PathEffect | null): Paint {
    return this.with({ pathEffect: effect ? effectSpec(effect) : null });
  }

  /** This paint blurring the edges of what it draws (a glow), or, given null, not. */
  maskFilter(filter: Blur | null): Paint {
    return this.with({ maskFilter: filter ? filterSpec(filter) : null });
  }

  /** This paint blurring or shadowing everything it draws, or, given null, not. */
  imageFilter(filter: Filter | null): Paint {
    return this.with({ imageFilter: filter ? filterSpec(filter) : null });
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

// ── Shapes' values ───────────────────────────────────────────────────────

/**
 * A rectangle: its left and top, its width and height, in pixels.
 *
 * @example
 * ```wren
 * import "gui/drawing" for Bounds
 * var b = Bounds.new(10, 10, 100, 40)
 * System.print(b.inset(4).width) //> 92
 * System.print(b.contains(50, 20)) //> true
 * ```
 *
 * @wren-value
 */
export class Bounds {
  /** The left edge, in pixels. */
  readonly x: number;
  /** The top edge, in pixels. */
  readonly y: number;
  /** The width, in pixels. */
  readonly width: number;
  /** The height, in pixels. */
  readonly height: number;

  /** The rectangle with its top-left at x, y. */
  constructor(x: number, y: number, width: number, height: number) {
    this.x = finite(x, "x");
    this.y = finite(y, "y");
    this.width = finite(width, "width");
    this.height = finite(height, "height");
  }

  /** This rectangle moved in by d pixels on every side (out, for a negative d). */
  inset(d: number): Bounds {
    return new Bounds(this.x + d, this.y + d, this.width - 2 * d, this.height - 2 * d);
  }

  /** Whether the point x, y is inside. */
  contains(x: number, y: number): boolean {
    return x >= this.x && y >= this.y && x < this.x + this.width && y < this.y + this.height;
  }
}

/**
 * Each corner's radius, clockwise from the top-left.
 *
 * @wren-value
 */
export class Corners {
  /** The top-left corner's radius. */
  readonly topLeft: number;
  /** The top-right corner's radius. */
  readonly topRight: number;
  /** The bottom-right corner's radius. */
  readonly bottomRight: number;
  /** The bottom-left corner's radius. */
  readonly bottomLeft: number;

  /** Corners of these radii, clockwise from the top-left. */
  constructor(topLeft: number, topRight: number, bottomRight: number, bottomLeft: number) {
    this.topLeft = Math.max(0, finite(topLeft, "a radius"));
    this.topRight = Math.max(0, finite(topRight, "a radius"));
    this.bottomRight = Math.max(0, finite(bottomRight, "a radius"));
    this.bottomLeft = Math.max(0, finite(bottomLeft, "a radius"));
  }
}

/**
 * A border drawn just inside a quad's edge: its width and colour.
 *
 * @wren-value
 */
export class Border {
  /** How wide the border is, in pixels. */
  readonly width: number;
  /** The border's colour. */
  readonly color: Color;

  /** A border width pixels wide in color. */
  constructor(width: number, color: Color) {
    this.width = Math.max(0, finite(width, "width"));
    this.color = color;
  }
}

function radii(radius: number | Corners): CornerRadii {
  if (typeof radius === "number") {
    const r = Math.max(0, finite(radius, "radius"));
    return [r, r, r, r];
  }
  return [radius.topLeft, radius.topRight, radius.bottomRight, radius.bottomLeft];
}

// ── Path ─────────────────────────────────────────────────────────────────

let pathSpec: (p: Path) => PathSpec;

/**
 * An outline made of lines and curves, built up point by point, then drawn, filled or clipped to.
 *
 * Each call adds to the path and returns it, so calls chain. The first
 * time a path is drawn it freezes (what was drawn cannot change under the
 * picture); `copy()` gives an unfrozen copy to carry on with.
 *
 * @example
 * ```wren
 * import "gui/drawing" for Path
 * var tri = Path.new().moveTo(10, 0).lineTo(20, 20).lineTo(0, 20).close()
 * System.print(tri.isEmpty()) //> false
 * ```
 *
 * @example
 * ```ts
 * import { Path } from "../../sdk/gui/drawing.ts";
 * const tri = new Path().moveTo(10, 0).lineTo(20, 20).lineTo(0, 20).close();
 * ```
 */
export class Path {
  private verbs: number[] = [];
  private rule: FillRule = "winding";
  private frozen: PathSpec | null = null;

  static {
    pathSpec = (p) => p.freeze();
  }

  /** Makes an empty path. */
  // The explicit documented constructor is part of the generated Wren factory surface.
  // oxlint-disable-next-line no-useless-constructor
  constructor() {}

  private add(...values: number[]): this {
    if (this.frozen)
      throw new Error("Path: this path has been drawn, so it cannot change; copy() it first.");
    for (const v of values) this.verbs.push(finite(v, "a point"));
    return this;
  }

  private freeze(): PathSpec {
    this.frozen ??= { kind: "verbs", verbs: this.verbs, fill: this.rule };
    return this.frozen;
  }

  /** Starts a new piece of the outline at x, y. */
  moveTo(x: number, y: number): this {
    return this.add(PATH_VERBS.moveTo, x, y);
  }

  /** A straight line to x, y. */
  lineTo(x: number, y: number): this {
    return this.add(PATH_VERBS.lineTo, x, y);
  }

  /** A curve to x, y bent towards the control point x1, y1. */
  quadTo(x1: number, y1: number, x: number, y: number): this {
    return this.add(PATH_VERBS.quadTo, x1, y1, x, y);
  }

  /** A curve to x, y bent by two control points. */
  cubicTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): this {
    return this.add(PATH_VERBS.cubicTo, x1, y1, x2, y2, x, y);
  }

  /** A conic curve to x, y bent towards x1, y1 by weight w (1 is a circular arc's shape). */
  conicTo(x1: number, y1: number, x: number, y: number, w: number): this {
    return this.add(PATH_VERBS.conicTo, x1, y1, x, y, w);
  }

  /** A line then a circular arc of radius that turns the corner from the current point via x1, y1 towards x2, y2. */
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): this {
    return this.add(PATH_VERBS.arcTo, x1, y1, x2, y2, radius);
  }

  /** An arc of the oval in the box x, y, width, height, from the start angle, sweep degrees clockwise. */
  arc(x: number, y: number, width: number, height: number, start: number, sweep: number): this {
    return this.add(PATH_VERBS.arc, x, y, width, height, start, sweep);
  }

  /** Closes the current piece with a line back to where it started. */
  close(): this {
    return this.add(PATH_VERBS.close);
  }

  /** Adds a rectangle as a piece of its own. */
  addRect(x: number, y: number, width: number, height: number): this {
    return this.add(PATH_VERBS.addRect, x, y, width, height);
  }

  /** Adds a rounded rectangle (one radius, or each corner's). */
  addRoundRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number | Corners,
  ): this {
    return this.add(PATH_VERBS.addRRect, x, y, width, height, ...radii(radius));
  }

  /** Adds the oval that fills the box x, y, width, height. */
  addOval(x: number, y: number, width: number, height: number): this {
    return this.add(PATH_VERBS.addOval, x, y, width, height);
  }

  /** Adds a circle around x, y. */
  addCircle(x: number, y: number, radius: number): this {
    return this.add(PATH_VERBS.addCircle, x, y, radius);
  }

  /** Which parts of a path that crosses itself are inside: "winding" (the default) or "evenOdd" (alternate). */
  fillRule(rule: FillRule): this {
    if (this.frozen)
      throw new Error("Path: this path has been drawn, so it cannot change; copy() it first.");
    this.rule = rule;
    return this;
  }

  /** Whether nothing has been added yet. */
  isEmpty(): boolean {
    return this.frozen?.kind === "op" ? false : this.verbs.length === 0;
  }

  /** An unfrozen copy of this path to carry on building. */
  copy(): Path {
    const out = new Path();
    const spec = this.freeze();
    if (spec.kind === "verbs") out.verbs = [...spec.verbs];
    else out.frozen = spec;
    out.rule = this.rule;
    return out;
  }

  private combine(op: "union" | "intersect" | "difference" | "xor", other: Path): Path {
    const out = new Path();
    out.frozen = { kind: "op", op, a: this.freeze(), b: other.freeze(), fill: "winding" };
    return out;
  }

  /** The outline of everything inside either path (frozen). */
  union(other: Path): Path {
    return this.combine("union", other);
  }

  /** The outline of what is inside both paths (frozen). */
  intersect(other: Path): Path {
    return this.combine("intersect", other);
  }

  /** The outline of what is inside this path but not other (frozen). */
  difference(other: Path): Path {
    return this.combine("difference", other);
  }

  /** The outline of what is inside exactly one of the paths (frozen). */
  xor(other: Path): Path {
    return this.combine("xor", other);
  }
}

// ── Bitmap ───────────────────────────────────────────────────────────────

let bitmapBytes: (b: Bitmap) => Uint8Array;

/** Straight RGBA pixels for `drawPixels`: `width` × `height`, four bytes (red, green, blue, alpha) a pixel, row by row. */
export interface Pixels {
  /** Pixels across. */
  readonly width: number;
  /** Pixels down. */
  readonly height: number;
  /** The bytes: width × height × 4. */
  readonly data: Uint8Array;
}

/**
 * A picture from an image file's bytes (PNG, JPEG, GIF or WebP), for `drawImage`.
 *
 * Read the bytes with `Files.readBlob` (or `Http.fetch(url).bytes()`); the
 * picture is decoded where it is drawn, once.
 *
 * @example
 * ```wren
 * import "gui/drawing" for Bitmap
 * import "system/files" for Files
 * var dot = Bitmap.new(Files.readBlob(Files.folder("pictures") + "/dot.png"))
 * System.print(dot.width) //> 16
 * ```
 *
 * @wren-handle
 */
export class Bitmap {
  /** The picture's width, in pixels. */
  readonly width: number;
  /** The picture's height, in pixels. */
  readonly height: number;
  private readonly bytes: Uint8Array;

  static {
    bitmapBytes = (b) => b.bytes;
  }

  /** The picture these image file bytes hold (an error for bytes that are not a PNG, JPEG, GIF or WebP image). */
  constructor(bytes: Uint8Array) {
    const size = imageSize(bytes);
    if (!size) throw new Error("Bitmap: these bytes are not a PNG, JPEG, GIF or WebP image.");
    this.bytes = bytes;
    this.width = size.width;
    this.height = size.height;
  }
}

// ── Painter ──────────────────────────────────────────────────────────────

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
 * are its size now. Transforms (`translate`, `rotate`, `scale`, `skew`,
 * `concat`) and clips apply to everything drawn after them, until the
 * `restore` that matches the `save` (or `saveLayer`) before them. A
 * painter is only good during its Paint event: the frame ends when the
 * event does.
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
   * import "gui/pictures" for Canvas
   * import "std/color" for Color
   * var canvas = Canvas.new()
   * canvas.onPaint {|e| e.painter.clear(Color.window) }
   * ```
   */
  clear(color?: Color): void {
    this.draw().clear(color ? color.toString() : null);
  }

  /** Fills everything inside the current clip with paint. */
  drawPaint(paint: Paint): void {
    this.draw().drawPaint(specOf(paint));
  }

  /** Draws a rectangle with its top-left at x, y. */
  drawRect(x: number, y: number, width: number, height: number, paint: Paint): void {
    this.draw().drawRect(x, y, width, height, specOf(paint));
  }

  /** Draws a rounded rectangle (one radius, or each corner's). */
  drawRoundRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number | Corners,
    paint: Paint,
  ): void {
    this.draw().drawRRect(x, y, width, height, radii(radius), specOf(paint));
  }

  /** Draws the oval that fills the box x, y, width, height. */
  drawOval(x: number, y: number, width: number, height: number, paint: Paint): void {
    this.draw().drawOval(x, y, width, height, specOf(paint));
  }

  /** Draws an arc of the oval in the box x, y, width, height, from the start angle, sweep degrees clockwise; with center, a pie slice. */
  drawArc(
    x: number,
    y: number,
    width: number,
    height: number,
    start: number,
    sweep: number,
    center: boolean,
    paint: Paint,
  ): void {
    this.draw().drawArc(x, y, width, height, start, sweep, explicitTrue(center), specOf(paint));
  }

  /**
   * Draws a circle around x, y.
   *
   * @example
   * ```wren
   * import "gui/pictures" for Canvas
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

  /** Draws the points x0, y0, x1, y1, … as dots ("points"), as separate lines between pairs ("lines"), or joined up ("polygon"). */
  drawPoints(mode: PointMode, points: number[], paint: Paint): void {
    if (points.length % 2) throw new Error("drawPoints: give an x and a y for each point.");
    this.draw().drawPoints(mode, numbers(points, "a point"), specOf(paint));
  }

  /**
   * Draws a path's outline or its inside, as the paint says; the path freezes.
   *
   * @example
   * ```wren
   * import "gui/pictures" for Canvas
   * import "gui/drawing" for Paint, Path
   * var star = Path.new().moveTo(50, 0).lineTo(61, 35).lineTo(98, 35).lineTo(68, 57).lineTo(79, 91).lineTo(50, 70).lineTo(21, 91).lineTo(32, 57).lineTo(2, 35).lineTo(39, 35).close()
   * Canvas.new().onPaint {|e| e.painter.drawPath(star, Paint.new()) }
   * ```
   */
  drawPath(path: Path, paint: Paint): void {
    this.draw().drawPath(pathSpec(path), specOf(paint));
  }

  /**
   * Draws a box with rounded corners filled with a colour or gradient, and a border inside its edge — one call for most of what a user interface draws.
   *
   * `radius` is one number or each corner's (`Corners`); `fill` may be
   * null for a border alone; `border` is left out for none.
   *
   * @example
   * ```wren
   * import "gui/pictures" for Canvas
   * import "gui/drawing" for Border, Bounds
   * import "std/color" for Color
   * Canvas.new().onPaint {|e|
   *   e.painter.drawQuad(Bounds.new(8, 8, 120, 32), 6, Color.button, Border.new(1, Color.accent))
   * }
   * ```
   */
  drawQuad(
    bounds: Bounds,
    radius: number | Corners,
    fill: Color | Gradient | null,
    border?: Border,
  ): void {
    const fillPaint =
      fill === null
        ? null
        : fill instanceof Gradient
          ? { ...DEFAULT_PAINT, shader: gradientSpec(fill) }
          : { ...DEFAULT_PAINT, color: fill.toString() };
    const borderPaint =
      border && border.width > 0
        ? {
            width: border.width,
            paint: {
              ...DEFAULT_PAINT,
              mode: "stroke" as const,
              strokeWidth: border.width,
              color: border.color.toString(),
            },
          }
        : null;
    this.draw().drawQuad(
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      radii(radius),
      fillPaint,
      borderPaint,
    );
  }

  /**
   * Draws a picture with its top-left at x, y, at its own size; a paint gives it an alpha, a blend mode or a filter, and with antialias off keeps pixels square when scaled.
   *
   * @example
   * ```wren
   * import "gui/pictures" for Canvas
   * import "gui/drawing" for Bitmap
   * import "system/files" for Files
   * var dot = Bitmap.new(Files.readBlob(Files.folder("pictures") + "/dot.png"))
   * Canvas.new().onPaint {|e| e.painter.drawImage(dot, 10, 10) }
   * ```
   */
  drawImage(bitmap: Bitmap, x: number, y: number, paint?: Paint): void {
    this.draw().drawImage(bitmapBytes(bitmap), x, y, null, null, paint ? specOf(paint) : null);
  }

  /** Draws a picture stretched to fill bounds. */
  drawImageRect(bitmap: Bitmap, bounds: Bounds, paint?: Paint): void {
    this.draw().drawImage(
      bitmapBytes(bitmap),
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      paint ? specOf(paint) : null,
    );
  }

  /**
   * Draws straight RGBA pixels (a camera frame, a framebuffer, pixels a program computed) with their top-left at x, y, one pixel per unit; they are copied, so the buffer may be refilled at once.
   *
   * @example
   * ```ts
   * import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
   * const red = { width: 2, height: 1, data: new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255]) };
   * workerCanvas().onPaint(({ painter }) => painter.drawPixels(red, 0, 0));
   * ```
   */
  drawPixels(pixels: Pixels, x: number, y: number, paint?: Paint): void {
    this.draw().drawPixels(pixels, x, y, null, null, paint ? specOf(paint) : null);
  }

  /** Draws straight RGBA pixels stretched to fill bounds; with antialias off they stay square. */
  drawPixelsRect(pixels: Pixels, bounds: Bounds, paint?: Paint): void {
    this.draw().drawPixels(
      pixels,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      paint ? specOf(paint) : null,
    );
  }

  /** Draws text with its baseline starting at x, y, in font (the desktop's UI font unless given). */
  drawText(text: string, x: number, y: number, paint: Paint, font?: Font): void {
    this.draw().drawText(textValue(text), x, y, specOf(paint), fontSpec(font));
  }

  /** How wide text is in font (the desktop's UI font unless given), in pixels. */
  measureText(text: string, font?: Font): number {
    return this.draw().measureText(textValue(text), fontSpec(font));
  }

  /**
   * How far font's letters rise above their baseline, in pixels (the
   * desktop's UI font unless given): text drawn at y + this has its top at y.
   *
   * @example
   * ```wren
   * import "gui/pictures" for Canvas
   * import "gui/drawing" for Paint
   * import "std/font" for Font
   * var canvas = Canvas.new()
   * canvas.onPaint {|e|
   *   var font = Font.new("display", 32)
   *   e.painter.drawText("Top", 10, 10 + e.painter.textAscent(font), Paint.new(), font)
   * }
   * ```
   */
  textAscent(font?: Font): number {
    return this.draw().textAscent(fontSpec(font));
  }

  /** Remembers the current transform and clip, until the matching `restore`. */
  save(): void {
    this.draw().save();
  }

  /** Like `save`, and draws everything until the matching `restore` on a layer of its own, which is then put down through paint (its alpha, blend mode, filter) — or plainly when given none. */
  saveLayer(paint?: Paint): void {
    this.draw().saveLayer(paint ? specOf(paint) : null);
  }

  /** Goes back to the transform and clip the matching `save` remembered. */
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

  /** Slants everything drawn after this: x moves by sx × y, y by sy × x. */
  skew(sx: number, sy: number): void {
    this.draw().skew(sx, sy);
  }

  /** Multiplies the transform by the matrix [a c e; b d f] (x' = a·x + c·y + e, y' = b·x + d·y + f). */
  concat(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.draw().concat(a, b, c, d, e, f);
  }

  /** Draws only inside the rectangle from now on (or, with outside, only outside it), until the matching `restore`. */
  clipRect(x: number, y: number, width: number, height: number, outside = false): void {
    this.draw().clipRect(x, y, width, height, explicitTrue(outside));
  }

  /** Draws only inside the rounded rectangle from now on, until the matching `restore`. */
  clipRoundRect(
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number | Corners,
  ): void {
    this.draw().clipRRect(x, y, width, height, radii(radius));
  }

  /** Draws only inside the path from now on (or, with outside, only outside it), until the matching `restore`; the path freezes. */
  clipPath(path: Path, outside = false): void {
    this.draw().clipPath(pathSpec(path), explicitTrue(outside));
  }

  /**
   * Draws everything until `endLayer` into the offscreen layer named name, covering the rectangle x, y, width × height, instead of onto the canvas; true when it carries on drawing into a layer of that name, rectangle and scale, false when the layer starts empty.
   *
   * A layer is a picture the canvas keeps between frames: draw an
   * expensive picture into it once, then `drawLayer` it each frame, moved,
   * for the cost of copying its pixels. Its rectangle is rounded out to
   * whole device pixels, and a move is rounded to whole device pixels too,
   * so the copy is exactly what drawing the same picture moved would give:
   * no blur, no seam at its edges. The canvas lets its layers go when its
   * size, its density or the theme changes (`drawLayer` then answers
   * false: draw the layer again), and keeps them otherwise until
   * `dropLayer`. A layer may be drawn over several frames (begin it again
   * with the same rectangle to carry on) and shows what has been drawn into
   * it so far. Inside a layer the canvas's clip does not apply, `clear` is
   * refused, and layers do not nest; the transform may not rotate or skew.
   *
   * @example
   * ```wren
   * import "gui/pictures" for Canvas
   * import "gui/drawing" for Paint
   * import "std/color" for Color
   * var dx = 0
   * Canvas.new().onPaint {|e|
   *   var p = e.painter
   *   if (!p.drawLayer("grid", dx, 0)) {
   *     p.beginLayer("grid", -200, 0, p.width + 400, p.height)
   *     for (x in 0...100) p.drawLine(x * 8 - 200, 0, x * 8 - 200, p.height, Paint.new().stroke(1).color(Color.accent))
   *     p.endLayer()
   *     p.drawLayer("grid", dx, 0)
   *   }
   * }
   * ```
   */
  beginLayer(name: string, x: number, y: number, width: number, height: number): boolean {
    return this.draw().beginLayer(textValue(name), x, y, width, height);
  }

  /** Ends what `beginLayer` began: drawing goes onto the canvas again. */
  endLayer(): void {
    this.draw().endLayer();
  }

  /** Draws the layer named name where its picture would land if drawn now moved by dx, dy (the move rounded to whole device pixels, its pixels copied as they are); false when the canvas has no such layer — never drawn, dropped, or let go when the canvas's size, density or theme changed. */
  drawLayer(name: string, dx = 0, dy = 0): boolean {
    return this.draw().drawLayer(textValue(name), dx, dy);
  }

  /**
   * Draws the layer named name where its picture would land if drawn now moved by dx, dy under the current scale (linearly resampled for interactive previews such as zooming); false when the canvas has no such layer.
   *
   * Unlike `drawLayer` (which insists on 1:1 device pixels and never resamples), `drawLayerScaled` lets a layer drawn at one scale stand in smoothly under another scale before being redrawn crisp at rest. Throws when the transform rotates or skews.
   *
   * @example
   * ```wren
   * import "gui/pictures" for Canvas
   * import "gui/drawing" for Paint
   * import "std/color" for Color
   * Canvas.new().onPaint {|e|
   *   var p = e.painter
   *   p.beginLayer("grid", 0, 0, p.width, p.height)
   *   p.drawRect(10, 10, 40, 40, Paint.new().color(Color.accent))
   *   p.endLayer()
   *   p.save()
   *   p.scale(1.5)
   *   p.drawLayerScaled("grid", 0, 0)
   *   p.restore()
   * }
   * ```
   */
  drawLayerScaled(name: string, dx = 0, dy = 0): boolean {
    return this.draw().drawLayerScaled(textValue(name), dx, dy);
  }

  /** Lets the layer named name go (nothing happens when there is none). */
  dropLayer(name: string): void {
    this.draw().dropLayer(textValue(name));
  }
}
