// The drawing surfaces of THIS thread: the ids a Painter names, the backend
// that draws on each, and the frame each is on. `sdk/gui/drawing.ts`'s
// Painter looks its surface up here; the CanvasKit implementation
// (canvaskit-surface.ts) registers surfaces as a page hands them over. In a
// thread with no surfaces (the page, a test) every lookup fails with a
// message a script can act on.
//
// DOM-free and CanvasKit-free: plain values and one interface.

/** Straight RGBA pixels, row by row: width × height × 4 bytes. */
export interface PixelsSpec {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
}

/** How colours blend with what is already drawn (Porter-Duff and the
 *  separable/non-separable modes). */
export type BlendModeName =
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

/** How a gradient repeats past its ends. */
export type TileModeName = "clamp" | "repeat" | "mirror" | "decal";

/** A shader's recipe. Colours are `Color` text forms, resolved at draw time. */
export type ShaderSpec =
  | {
      readonly kind: "linear";
      readonly x0: number;
      readonly y0: number;
      readonly x1: number;
      readonly y1: number;
      readonly colors: readonly string[];
      readonly stops: readonly number[] | null;
      readonly tile: TileModeName;
    }
  | {
      readonly kind: "radial";
      readonly cx: number;
      readonly cy: number;
      readonly radius: number;
      readonly colors: readonly string[];
      readonly stops: readonly number[] | null;
      readonly tile: TileModeName;
    }
  | {
      readonly kind: "sweep";
      readonly cx: number;
      readonly cy: number;
      readonly start: number;
      readonly end: number;
      readonly colors: readonly string[];
      readonly stops: readonly number[] | null;
      readonly tile: TileModeName;
    }
  | {
      readonly kind: "conical";
      readonly x0: number;
      readonly y0: number;
      readonly r0: number;
      readonly x1: number;
      readonly y1: number;
      readonly r1: number;
      readonly colors: readonly string[];
      readonly stops: readonly number[] | null;
      readonly tile: TileModeName;
    }
  | {
      /** A 4×4 ordered-dither halftone: `color` on `density` (0 to 1) of
       *  the pixels, `surface` (null: clear) on the rest, one cell per
       *  painter pixel, repeating. */
      readonly kind: "halftone";
      readonly color: string;
      readonly surface: string | null;
      readonly density: number;
    };

/** What happens to a shape's outline before it is stroked or filled. */
export type PathEffectSpec =
  | { readonly kind: "dash"; readonly intervals: readonly number[]; readonly phase: number }
  | { readonly kind: "corner"; readonly radius: number };

/** A blur or a drop shadow. */
export type FilterSpec =
  | { readonly kind: "blur"; readonly sigma: number }
  | {
      readonly kind: "shadow";
      readonly dx: number;
      readonly dy: number;
      readonly sigma: number;
      readonly color: string;
      /** Only the shadow, not the shape. */
      readonly only: boolean;
    };

/** How a shape is drawn, as the backend receives it. Colours are the
 *  `Color` text form (`accent`, `#336699`, `#336699/#88aadd`), resolved at
 *  draw time so a theme colour is never frozen. */
export interface PaintSpec {
  readonly color: string;
  readonly alpha: number;
  readonly mode: "fill" | "stroke";
  readonly strokeWidth: number;
  readonly cap: "butt" | "round" | "square";
  readonly join: "miter" | "round" | "bevel";
  readonly miter: number;
  readonly antialias: boolean;
  readonly blend: BlendModeName;
  readonly shader: ShaderSpec | null;
  readonly pathEffect: PathEffectSpec | null;
  /** A blur of the shape's own coverage (a soft edge, a glow). */
  readonly maskFilter: FilterSpec | null;
  /** A blur or shadow of what the paint draws. */
  readonly imageFilter: FilterSpec | null;
}

/** A path's recipe: flat verbs (PATH_VERBS), or two paths combined. A
 *  path is frozen once drawn, so the backend may cache what it built. */
export type PathSpec =
  | {
      readonly kind: "verbs";
      readonly verbs: readonly number[];
      readonly fill: "winding" | "evenOdd";
    }
  | {
      readonly kind: "op";
      readonly op: "union" | "intersect" | "difference" | "xor";
      readonly a: PathSpec;
      readonly b: PathSpec;
      readonly fill: "winding" | "evenOdd";
    };

/** The verb codes in a PathSpec's `verbs`, each followed by its numbers. */
export const PATH_VERBS = {
  moveTo: 0, // x y
  lineTo: 1, // x y
  quadTo: 2, // x1 y1 x y
  cubicTo: 3, // x1 y1 x2 y2 x y
  conicTo: 4, // x1 y1 x y w
  close: 5, //
  arcTo: 6, // x1 y1 x2 y2 radius
  addRect: 7, // x y w h
  addOval: 8, // x y w h
  addCircle: 9, // cx cy r
  addRRect: 10, // x y w h tl tr br bl
  arc: 11, // x y w h start sweep
} as const;

/** Each corner's radius: top-left, top-right, bottom-right, bottom-left. */
export type CornerRadii = readonly [number, number, number, number];

/** A face, size and styles, as `std/font`'s Font carries them. */
export interface FontSpec {
  readonly name: string;
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
}

/** What one surface can do. Coordinates are CSS pixels; the backend owns the
 *  device scale underneath. */
export interface DrawingBackend {
  clear(color: string | null): void;
  drawPaint(paint: PaintSpec): void;
  drawRect(x: number, y: number, width: number, height: number, paint: PaintSpec): void;
  drawRRect(x: number, y: number, w: number, h: number, radii: CornerRadii, paint: PaintSpec): void;
  drawOval(x: number, y: number, width: number, height: number, paint: PaintSpec): void;
  drawArc(
    x: number,
    y: number,
    width: number,
    height: number,
    start: number,
    sweep: number,
    center: boolean,
    paint: PaintSpec,
  ): void;
  drawCircle(x: number, y: number, radius: number, paint: PaintSpec): void;
  drawLine(x0: number, y0: number, x1: number, y1: number, paint: PaintSpec): void;
  drawPoints(mode: "points" | "lines" | "polygon", xy: readonly number[], paint: PaintSpec): void;
  /** resourceKey identifies immutable producer-owned data across cloned frames.
   * Omit it for direct drawing, where object identity is preserved. */
  drawPath(path: PathSpec, paint: PaintSpec, resourceKey?: string): void;
  /** A rounded box filled, then its border stroked inside its edge. */
  drawQuad(
    x: number,
    y: number,
    w: number,
    h: number,
    radii: CornerRadii,
    fill: PaintSpec | null,
    border: { readonly width: number; readonly paint: PaintSpec } | null,
  ): void;
  /** Draws an encoded image (its bytes: the same object each time for the
   *  same Bitmap, or its stable resourceKey after transport) at x, y, or stretched into width ×
   *  height; a paint with antialias off samples nearest pixels. */
  drawImage(
    image: Uint8Array,
    x: number,
    y: number,
    width: number | null,
    height: number | null,
    paint: PaintSpec | null,
    resourceKey?: string,
  ): void;
  /** Draws straight (unpremultiplied) RGBA pixels, row by row, at x, y, or
   *  stretched into width × height; a paint with antialias off samples
   *  nearest pixels. The pixels are copied: a caller may reuse the buffer. */
  drawPixels(
    pixels: PixelsSpec,
    x: number,
    y: number,
    width: number | null,
    height: number | null,
    paint: PaintSpec | null,
  ): void;
  drawText(text: string, x: number, y: number, paint: PaintSpec, font: FontSpec | null): void;
  measureText(text: string, font: FontSpec | null): number;
  /** How far a font's letters rise above their baseline, in pixels. */
  textAscent(font: FontSpec | null): number;
  save(): void;
  saveLayer(paint: PaintSpec | null): void;
  restore(): void;
  translate(dx: number, dy: number): void;
  rotate(degrees: number): void;
  scale(sx: number, sy: number): void;
  skew(sx: number, sy: number): void;
  /** Multiply the transform by the affine matrix [a c e; b d f]. */
  concat(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clipRect(x: number, y: number, width: number, height: number, subtract: boolean): void;
  clipRRect(x: number, y: number, w: number, h: number, radii: CornerRadii): void;
  clipPath(path: PathSpec, subtract: boolean, resourceKey?: string): void;
  /** Draws what follows, until `endLayer`, into the offscreen layer `name`
   *  covering x, y, width × height (rounded out to whole device pixels,
   *  layers.ts). Carries on drawing into the layer when it already exists
   *  with these bounds and this scale (true); otherwise starts it empty
   *  (false). The canvas's clip does not apply inside; layers do not nest,
   *  and `clear` is refused inside one. */
  beginLayer(name: string, x: number, y: number, width: number, height: number): boolean;
  /** Ends what `beginLayer` began: drawing goes to the canvas again. */
  endLayer(): void;
  /** Draws layer `name` where its content would land if drawn now moved by
   *  dx, dy, the move rounded to whole device pixels, its pixels copied
   *  unresampled. False when there is no such layer (never drawn, dropped,
   *  or let go when the canvas's size, scale or theme changed). */
  drawLayer(name: string, dx: number, dy: number): boolean;
  /** Draws layer `name` where its content would land if drawn now moved by
   *  dx, dy under the current scale (linearly resampled). False when there
   *  is no such layer. */
  drawLayerScaled(name: string, dx: number, dy: number): boolean;
  /** Lets layer `name` go. */
  dropLayer(name: string): void;
}

/** A surface as a thread's registry holds it. */
export interface DrawingSurface {
  /** The backend for a painter of `frame`: begins that frame (a fresh,
   *  cleared picture) the first time it is asked. Throws for a frame the
   *  surface already presented (a painter kept past its Paint event). */
  begin(frame: number): DrawingBackend;
}

const surfaces = new Map<number, DrawingSurface>();

export function registerSurface(id: number, surface: DrawingSurface): void {
  surfaces.set(id, surface);
}

export function unregisterSurface(id: number): void {
  surfaces.delete(id);
}

/** The backend a painter draws through. Throws for a surface this thread
 *  does not hold, and for a painter from a frame that already ended. */
export function drawingBackend(surface: number, frame: number): DrawingBackend {
  const s = surfaces.get(surface);
  if (!s)
    throw new Error(
      "Painter: this canvas is not drawn here (paint in the canvas's Paint event, in a program that runs in a worker).",
    );
  return s.begin(frame);
}

/** One step of a retained picture a page hands a thread to draw whole (a
 *  Shape's figure): the backend's own calls, as values. */
export type DrawingOperation = Exclude<keyof DrawingBackend, "measureText" | "textAscent">;

/** Every pixel-producing backend operation, as a structured-cloneable value. */
export type DrawingCommand = {
  [K in DrawingOperation]: { readonly op: K; readonly args: Parameters<DrawingBackend[K]> };
}[DrawingOperation];

export type PictureCommand =
  | DrawingCommand
  | {
      readonly op: "line";
      readonly x0: number;
      readonly y0: number;
      readonly x1: number;
      readonly y1: number;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "rect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "circle";
      readonly x: number;
      readonly y: number;
      readonly radius: number;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "oval";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly paint: PaintSpec;
    }
  | {
      readonly op: "rrect";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radii: CornerRadii;
      readonly paint: PaintSpec;
    }
  | {
      /** Text whose TOP (not baseline) is at x, y. */
      readonly op: "text";
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly paint: PaintSpec;
      readonly font: FontSpec;
    };

/** Draw a picture's steps through a backend, in order. */
export function replayPicture(backend: DrawingBackend, picture: readonly PictureCommand[]): void {
  for (const command of picture) replayCommand(backend, command);
}

/** Whether a picture creates, appends to, or drops persistent offscreen layers. */
export function hasLayerMutation(picture: readonly PictureCommand[]): boolean {
  return picture.some((c) => c.op === "beginLayer" || c.op === "dropLayer");
}

/** Replay only the commands of a superseded frame that mutate persistent
 *  offscreen layers (keeping the transform stack exact for `beginLayer`),
 *  skipping main-canvas drawing. */
export function replayLayerMutations(
  backend: DrawingBackend,
  picture: readonly PictureCommand[],
): void {
  let inLayer = false;
  for (const c of picture) {
    if (inLayer) {
      replayCommand(backend, c);
      if (c.op === "endLayer") inLayer = false;
      continue;
    }
    switch (c.op) {
      case "beginLayer":
        replayCommand(backend, c);
        inLayer = true;
        break;
      case "dropLayer":
      case "save":
      case "restore":
      case "translate":
      case "rotate":
      case "scale":
      case "skew":
      case "concat":
        replayCommand(backend, c);
        break;
      case "saveLayer":
        backend.save();
        break;
    }
  }
}

function replayBackendCall(
  backend: DrawingBackend,
  method: DrawingBackend[DrawingOperation],
  command: { readonly args: readonly unknown[] },
): void {
  Reflect.apply(method, backend, [...command.args]);
}

function replayCommand(backend: DrawingBackend, c: PictureCommand): void {
  const op = c.op;
  switch (op) {
    case "clear":
    case "drawPaint":
    case "drawRect":
    case "drawRRect":
    case "drawOval":
    case "drawArc":
    case "drawCircle":
    case "drawLine":
    case "drawPoints":
    case "drawPath":
    case "drawQuad":
    case "drawImage":
    case "drawPixels":
    case "drawText":
    case "save":
    case "saveLayer":
    case "restore":
    case "translate":
    case "rotate":
    case "scale":
    case "skew":
    case "concat":
    case "clipRect":
    case "clipRRect":
    case "clipPath":
    case "beginLayer":
    case "endLayer":
    case "drawLayer":
    case "drawLayerScaled":
    case "dropLayer":
      replayBackendCall(backend, backend[op], c);
      break;
    case "line":
      backend.drawLine(c.x0, c.y0, c.x1, c.y1, c.paint);
      break;
    case "rect":
      backend.drawRect(c.x, c.y, c.width, c.height, c.paint);
      break;
    case "circle":
      backend.drawCircle(c.x, c.y, c.radius, c.paint);
      break;
    case "oval":
      backend.drawOval(c.x, c.y, c.width, c.height, c.paint);
      break;
    case "rrect":
      backend.drawRRect(c.x, c.y, c.width, c.height, c.radii, c.paint);
      break;
    case "text":
      backend.drawText(c.text, c.x, c.y + backend.textAscent(c.font), c.paint, c.font);
      break;
  }
}
