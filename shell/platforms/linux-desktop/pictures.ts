// The pictures of other programs (theme icons, a notification's picture, tray
// icons), from files and as pixels over the bus. What is in them is theirs, so
// nothing larger than MOST_SIDE is taken, and their files are read in a process
// of its own (`pictures-apart.ts`). SVG is the exception: the desktop's own Skia
// draws it, in a worker.
import type { PictureReader } from "../../../sdk/platform/native/linux/pictures-apart.ts";
import type { CanvasPixels } from "../../../sdk/gui/toolkit.ts";

/** No picture is wider or higher. */
export const MOST_SIDE = 4096;
/** Of an SVG file; an icon's has a few thousand. */
const MOST_SVG_BYTES = 1 << 20;
/** How many of a picture's pixels, each way, one of the smaller ones is made of. */
const SAMPLES = 4;

/** Rows of pixels as they came. */
export interface Rows {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array | Uint8ClampedArray;
  /** The bytes from one row to the next. */
  readonly row: number;
  /** The bytes of a pixel, and where in it the colours are. Without `alpha`
   *  everything is seen. */
  readonly each: number;
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha?: number;
}

/** `rows` as a picture no more than `most` pixels across; null where they are
 *  none: too large, or with fewer bytes than they say. */
export function pictureOf(rows: Rows, most: number): CanvasPixels | null {
  const { width, height, data, row, each } = rows;
  const possible = [width, height].every(
    (side) => Number.isInteger(side) && side >= 1 && side <= MOST_SIDE,
  );
  // The last row may end with its last pixel.
  if (!possible || row < width * each || data.length < row * (height - 1) + width * each)
    return null;
  const smaller = Math.min(1, most / Math.max(width, height));
  const across = Math.max(1, Math.round(width * smaller));
  const down = Math.max(1, Math.round(height * smaller));
  const out = new Uint8ClampedArray(across * down * 4);
  const byRow = Math.min(SAMPLES, Math.ceil(height / down));
  const byColumn = Math.min(SAMPLES, Math.ceil(width / across));
  for (let y = 0; y < down; y++)
    for (let x = 0; x < across; x++) {
      let [red, green, blue, alpha] = [0, 0, 0, 0];
      for (let r = 0; r < byRow; r++)
        for (let c = 0; c < byColumn; c++) {
          const from =
            Math.floor(((y + (r + 0.5) / byRow) * height) / down) * row +
            Math.floor(((x + (c + 0.5) / byColumn) * width) / across) * each;
          const seen = rows.alpha === undefined ? 255 : (data[from + rows.alpha] ?? 0);
          red += (data[from + rows.red] ?? 0) * seen;
          green += (data[from + rows.green] ?? 0) * seen;
          blue += (data[from + rows.blue] ?? 0) * seen;
          alpha += seen;
        }
      if (alpha) out.set([red / alpha, green / alpha, blue / alpha], (y * across + x) * 4);
      out[(y * across + x) * 4 + 3] = alpha / (byRow * byColumn);
    }
  return { width: across, height: down, data: out };
}

/** How many pictures of one program, and of all, are under way at once. */
const OF_ONE = 4;
const OF_ALL = 16;

/** Reads the pictures that programs send word of, as they like: one too many is
 *  null, so none fills the desktop's memory or keeps the others waiting. */
export function picturesAtOnce(): <T>(
  program: string,
  read: () => Promise<T | null>,
) => Promise<T | null> {
  const under = new Map<string, number>();
  let all = 0;
  return async (program, read) => {
    const own = under.get(program) ?? 0;
    if (own >= OF_ONE || all >= OF_ALL) {
      console.warn(`[linux-desktop] ${program} shows too many pictures at once`);
      return null;
    }
    under.set(program, own + 1);
    all++;
    try {
      return await read();
    } finally {
      all--;
      const left = (under.get(program) ?? 1) - 1;
      if (left) under.set(program, left);
      else under.delete(program);
    }
  };
}

/** SVG, which may open with a comment or an XML line. */
const isSvg = (bytes: Uint8Array): boolean =>
  /<svg|<\?xml/i.test(new TextDecoder().decode(bytes.subarray(0, 1024)));

/** Throws where an SVG file is larger than any that is drawn. */
export function checkSvg(bytes: Uint8Array): void {
  if (bytes.length > MOST_SVG_BYTES) throw new Error("The SVG picture is too large");
}

export function pictureDecoder(
  reader: Pick<PictureReader, "read">,
  rasterizeSvg?: (bytes: Uint8Array, signal: AbortSignal) => Promise<CanvasPixels>,
): (bytes: Uint8Array, size: number) => Promise<CanvasPixels> {
  return async (bytes, size) => {
    if (!isSvg(bytes)) return reader.read(bytes, size);
    if (!rasterizeSvg) throw new Error("No SVG pictures are drawn here");
    checkSvg(bytes);
    const { width, height, data } = await rasterizeSvg(bytes, AbortSignal.timeout(10_000));
    const drawn = pictureOf(
      { width, height, data, row: width * 4, each: 4, red: 0, green: 1, blue: 2, alpha: 3 },
      size,
    );
    if (!drawn) throw new Error("The SVG picture could not be drawn");
    return drawn;
  };
}
