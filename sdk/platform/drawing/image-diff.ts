// Comparing two pictures pixel for pixel: how many pixels differ, an image
// marking them, and the changed areas merged into rectangles a review steps
// through. Pure and headless; the raster worker (raster-worker.ts) runs it
// off the page's thread for a test's snapshot, and the review widget falls
// back to `changedRegions` for a diff that came without its regions.

/** A picture's pixels: RGBA, 8 bits a channel, not premultiplied, row after row. */
export interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** A rectangle of a picture, in its pixels. */
export interface Region {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What comparing two pictures of one size found. */
export interface PixelDiff {
  /** How many pixels differ. */
  readonly differing: number;
  /** Red where they differ, transparent elsewhere. */
  readonly diff: { readonly width: number; readonly height: number; readonly rgba: Uint8Array };
  /** The changed areas (`changedRegions` of `diff`). */
  readonly regions: readonly Region[];
}

/** The pixels where two images differ: `differing` counts them, and `diff` is
 *  red there and transparent elsewhere. Null when the sizes differ. */
export function diffImages(
  a: Pixels,
  b: Pixels,
): { differing: number; diff: { width: number; height: number; rgba: Uint8Array } } | null {
  if (a.width !== b.width || a.height !== b.height) return null;
  const rgba = new Uint8Array(a.width * a.height * 4);
  let differing = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (
      a.rgba[i] !== b.rgba[i] ||
      a.rgba[i + 1] !== b.rgba[i + 1] ||
      a.rgba[i + 2] !== b.rgba[i + 2] ||
      a.rgba[i + 3] !== b.rgba[i + 3]
    ) {
      differing++;
      rgba[i] = 255;
      rgba[i + 3] = 255;
    }
  }
  return { differing, diff: { width: a.width, height: a.height, rgba } };
}

/** `diffImages` with the changed areas: null when the sizes differ. */
export function comparePixels(a: Pixels, b: Pixels): PixelDiff | null {
  const found = diffImages(a, b);
  return found && { ...found, regions: found.differing ? changedRegions(found.diff) : [] };
}

/** The changed areas, merged from a `cell`-pixel grid over the diff image's
 *  non-transparent pixels, top-to-bottom then left-to-right. */
export function changedRegions(diff: Pixels, cell = 16): Region[] {
  const { width, height, rgba } = diff;
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const hit = new Uint8Array(cols * rows);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / cell) * cols;
    for (let x = 0; x < width; x++)
      if (rgba[(y * width + x) * 4 + 3] !== 0) hit[row + Math.floor(x / cell)] = 1;
  }
  // Cells that share an edge are one region: its bounding box.
  const regions: Region[] = [];
  const stack: number[] = [];
  for (let start = 0; start < hit.length; start++) {
    if (hit[start] !== 1) continue;
    hit[start] = 2;
    stack.push(start);
    let minC = cols,
      minR = rows,
      maxC = -1,
      maxR = -1;
    while (stack.length) {
      const at = stack.pop();
      if (at === undefined) break;
      const c = at % cols,
        r = Math.floor(at / cols);
      minC = Math.min(minC, c);
      maxC = Math.max(maxC, c);
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r);
      const next = [
        c > 0 ? at - 1 : -1,
        c < cols - 1 ? at + 1 : -1,
        r > 0 ? at - cols : -1,
        r < rows - 1 ? at + cols : -1,
      ];
      for (const n of next)
        if (n >= 0 && hit[n] === 1) {
          hit[n] = 2;
          stack.push(n);
        }
    }
    const x = minC * cell,
      y = minR * cell;
    regions.push({
      x,
      y,
      width: Math.min(width, (maxC + 1) * cell) - x,
      height: Math.min(height, (maxR + 1) * cell) - y,
    });
  }
  return regions.sort((a, b) => a.y - b.y || a.x - b.x);
}
