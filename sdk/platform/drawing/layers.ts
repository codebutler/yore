// The arithmetic of a Painter's offscreen layers (DrawingBackend's
// beginLayer / drawLayer), shared by every backend so each one places a
// layer's pixels on exactly the same device pixels: the CanvasKit surface
// that rasterizes the layer once and blits it (skia-surface.ts), and the
// command surface that replays the layer's drawing in its place
// (command-surface.ts).
//
// A layer covers a rectangle of DEVICE pixels, whole ones: the rectangle the
// painter gave, mapped through the transform at beginLayer and rounded out.
// Drawing it moves its pixels by a whole number of device pixels, so the blit
// is a copy (no resampling, no half-pixel blur), and a copy of a raster is
// exactly what drawing the same shapes moved by that many device pixels
// gives: Skia's rasterization does not change under a whole-pixel move.
//
// Pure: no CanvasKit, no DOM.

/** An affine transform [a c e; b d f]: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** m · n (n applied first). */
export function multiply(m: Affine, n: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const [a2, b2, c2, d2, e2, f2] = n;
  return [
    a * a2 + c * b2,
    b * a2 + d * b2,
    a * c2 + c * d2,
    b * c2 + d * d2,
    a * e2 + c * f2 + e,
    b * e2 + d * f2 + f,
  ];
}

/** The transform that undoes m. Throws for a transform that flattens. */
export function invert(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!det) throw new Error("Painter: this transform flattens everything; it has no inverse");
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/** The transform stack a backend's canvas keeps, mirrored in numbers:
 *  save/saveLayer push, restore pops, the transforms multiply the top. */
export class TransformStack {
  #stack: Affine[] = [IDENTITY];

  /** Starts over from `base` (a frame's device scale). */
  reset(base: Affine): void {
    this.#stack = [base];
  }

  get current(): Affine {
    const top = this.#stack[this.#stack.length - 1];
    if (!top) throw new Error("TransformStack lost its base");
    return top;
  }

  save(): void {
    this.#stack.push(this.current);
  }

  restore(): void {
    if (this.#stack.length > 1) this.#stack.pop();
  }

  #then(n: Affine): void {
    this.#stack[this.#stack.length - 1] = multiply(this.current, n);
  }

  translate(dx: number, dy: number): void {
    this.#then([1, 0, 0, 1, dx, dy]);
  }

  scale(sx: number, sy: number): void {
    this.#then([sx, 0, 0, sy, 0, 0]);
  }

  rotate(degrees: number): void {
    const r = (degrees * Math.PI) / 180;
    const cos = Math.cos(r);
    const sin = Math.sin(r);
    this.#then([cos, sin, -sin, cos, 0, 0]);
  }

  skew(sx: number, sy: number): void {
    this.#then([1, sy, sx, 1, 0, 0]);
  }

  concat(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.#then([a, b, c, d, e, f]);
  }
}

/** The most device pixels a layer may be on a side: what every GPU of the
 *  last decade takes as one texture. */
export const LAYER_MAX_SIDE = 8192;
/** The most device pixels a layer may hold in all (about 128 MB of RGBA). */
export const LAYER_MAX_PIXELS = 32 * 1024 * 1024;

/** Where a layer's pixels are and how its content was placed in them. */
export interface LayerGeometry {
  /** The layer's rectangle, whole device pixels. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** The transform its content was drawn with (device pixels). */
  readonly matrix: Affine;
}

const near = (u: number, v: number) =>
  Math.abs(u - v) <= 1e-9 * Math.max(1, Math.abs(u), Math.abs(v));

/** Whether two transforms scale, rotate and skew alike (they may move apart). */
export function sameLinear(m: Affine, n: Affine): boolean {
  return near(m[0], n[0]) && near(m[1], n[1]) && near(m[2], n[2]) && near(m[3], n[3]);
}

/** The layer a painter's rectangle makes under `matrix` (device pixels):
 *  its corners mapped and rounded out to whole device pixels. Throws for a
 *  transform that rotates or skews (a layer is an upright rectangle of
 *  pixels) and for a layer too big to be one texture. */
export function layerGeometry(
  matrix: Affine,
  x: number,
  y: number,
  width: number,
  height: number,
): LayerGeometry {
  const [a, b, c, d, e, f] = matrix;
  if (b !== 0 || c !== 0)
    throw new Error("Painter: a layer needs a transform that neither rotates nor skews");
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height))
    throw new Error("Painter: a layer needs a width and a height greater than 0");
  const xs = [a * x + e, a * (x + width) + e];
  const ys = [d * y + f, d * (y + height) + f];
  // A hair of tolerance, so 99.99999999 rounds to the 100 it means.
  const x0 = Math.floor(Math.min(...xs) + 1e-6);
  const y0 = Math.floor(Math.min(...ys) + 1e-6);
  const x1 = Math.ceil(Math.max(...xs) - 1e-6);
  const y1 = Math.ceil(Math.max(...ys) - 1e-6);
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  if (w > LAYER_MAX_SIDE || h > LAYER_MAX_SIDE || w * h > LAYER_MAX_PIXELS)
    throw new Error(
      `Painter: a layer of ${String(w)}×${String(h)} device pixels is too big (at most ${String(LAYER_MAX_SIDE)} a side and ${String(LAYER_MAX_PIXELS)} in all)`,
    );
  return { x: x0, y: y0, width: w, height: h, matrix };
}

/** Whether `geometry` is the layer `next` would make again (so drawing into
 *  it carries on where the last beginLayer left off). */
export function sameLayer(geometry: LayerGeometry, next: LayerGeometry): boolean {
  return (
    geometry.x === next.x &&
    geometry.y === next.y &&
    geometry.width === next.width &&
    geometry.height === next.height &&
    sameLinear(geometry.matrix, next.matrix)
  );
}

/**
 * Where a layer's top-left device pixel goes when drawn under `matrix`
 * moved by (dx, dy): where its content would land if drawn now, moved, with
 * the move rounded to whole device pixels. Throws when `matrix` scales,
 * rotates or skews differently from the one the layer was drawn with (its
 * pixels would have to be resampled).
 */
export function layerPlacement(
  geometry: LayerGeometry,
  matrix: Affine,
  dx: number,
  dy: number,
): { readonly x: number; readonly y: number } {
  if (!sameLinear(geometry.matrix, matrix))
    throw new Error(
      "Painter: drawLayer needs the scale (and rotation) the layer was drawn with; draw the layer again",
    );
  const [a, b, c, d, e, f] = matrix;
  // The content's origin then and now, in device pixels.
  const nowX = a * dx + c * dy + e;
  const nowY = b * dx + d * dy + f;
  return {
    x: geometry.x + Math.round(nowX - geometry.matrix[4]),
    y: geometry.y + Math.round(nowY - geometry.matrix[5]),
  };
}

/**
 * Where a layer's pixels land (linearly resampled) when drawn under `matrix`
 * moved by (dx, dy). Throws when `matrix` rotates or skews, or when either
 * transform scales non-positively.
 */
export function layerScaledPlacement(
  geometry: LayerGeometry,
  matrix: Affine,
  dx: number,
  dy: number,
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const [a, b, c, d, e, f] = matrix;
  const [ga, gb, gc, gd, ge, gf] = geometry.matrix;
  if (b !== 0 || c !== 0 || gb !== 0 || gc !== 0)
    throw new Error("Painter: drawLayerScaled needs a transform that neither rotates nor skews");
  if (!(a > 0) || !(d > 0) || !(ga > 0) || !(gd > 0))
    throw new Error("Painter: drawLayerScaled needs a positive scale");
  const sx = a / ga;
  const sy = d / gd;
  return {
    x: sx * (geometry.x - ge) + a * dx + e,
    y: sy * (geometry.y - gf) + d * dy + f,
    width: sx * geometry.width,
    height: sy * geometry.height,
  };
}
