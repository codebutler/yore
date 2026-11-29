// Cam's filters (#1803): each paints one camera frame with the Painter into
// Cam's fixed output picture. The frame is straight RGBA from the camera
// service; the filters that work in cells sample it here, in plain code, and
// every filter draws through `drawPixels`, rects and text — so the picture
// is the same on every renderer, and the same picture is what a snapshot reads.
import { Bounds, Paint, type Painter, type Pixels } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";

/** Cam's output picture, in painter pixels: every filter is fitted into it. */
export const OUTPUT_WIDTH = 640;
export const OUTPUT_HEIGHT = 480;

const ASCII_RAMP = " .,:;i1tfLCG08@";
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
const GB_PALETTE = [
  [0x0f, 0x38, 0x0f],
  [0x30, 0x62, 0x30],
  [0x8b, 0xac, 0x0f],
  [0x9b, 0xbc, 0x0f],
];
const BLACK = Color.hex("#000000");
const SMOOTH = new Paint();
const CRISP = new Paint().antialias(false);
const SCANLINE = new Paint().color(BLACK).alpha(0.35);
const CRT_TINT = new Paint().color(Color.hex("#0a280a")).blendMode("screen");
const ASCII_INK = new Paint().color(Color.hex("#b6ffb6"));
const ASCII_FONT = new Font("code", 14);
const ASCII_CELL_WIDTH = 8.4;
const ASCII_CELL_HEIGHT = 11.9;
/** A baseline under the cell's top for the 14 px face: the text's top sits
 *  at the cell's top, as the grid has always drawn. */
const ASCII_BASELINE = 11.5;

/** Paints a frame; returns the part of the picture the frame's image covers. */
type CamFilter = (painter: Painter, frame: Pixels, detail: number) => Bounds;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v | 0));
}

/** The largest rectangle of `width`:`height` that fits the picture, centred. */
function fit(width: number, height: number): Bounds {
  const scale = Math.min(OUTPUT_WIDTH / width, OUTPUT_HEIGHT / height);
  const w = width * scale,
    h = height * scale;
  return new Bounds((OUTPUT_WIDTH - w) / 2, (OUTPUT_HEIGHT - h) / 2, w, h);
}

/** Draws pixels into `at`, flipped left to right (a camera preview is a mirror). */
function drawMirrored(painter: Painter, pixels: Pixels, at: Bounds, paint: Paint): void {
  painter.save();
  painter.translate(2 * at.x + at.width, 0);
  painter.scale(-1, 1);
  painter.drawPixelsRect(pixels, at, paint);
  painter.restore();
}

/** The frame averaged into `cols` × `rows` cells, mirrored: RGB per cell. */
export function sample(frame: Pixels, cols: number, rows: number): Uint8Array {
  const out = new Uint8Array(cols * rows * 3);
  const { width, height, data } = frame;
  for (let row = 0; row < rows; row++) {
    const y0 = Math.floor((row * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / rows));
    for (let col = 0; col < cols; col++) {
      // Mirrored: the first cell takes the frame's right edge.
      const x0 = width - Math.max(1, Math.floor(((col + 1) * width) / cols));
      const x1 = Math.max(x0 + 1, width - Math.floor((col * width) / cols));
      let r = 0,
        g = 0,
        b = 0,
        n = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0, i = (y * width + x0) * 4; x < x1; x++, i += 4) {
          const red = data[i];
          const green = data[i + 1];
          const blue = data[i + 2];
          // Missing typed-array reads used to feed `undefined` into these
          // sums, making the cell output NaN (then zero on Uint8Array write).
          r += red ?? Number.NaN;
          g += green ?? Number.NaN;
          b += blue ?? Number.NaN;
          n++;
        }
      const o = (row * cols + col) * 3;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
    }
  }
  return out;
}

function luminance(rgb: Uint8Array, cell: number): number {
  const red = rgb[cell * 3];
  const green = rgb[cell * 3 + 1];
  const blue = rgb[cell * 3 + 2];
  if (red === undefined || green === undefined || blue === undefined) return Number.NaN;
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

/** Cells as opaque RGBA pixels, one pixel a cell. */
function cellPixels(
  cols: number,
  rows: number,
  color: (cell: number, x: number, y: number) => ArrayLike<number>,
): Pixels {
  const data = new Uint8Array(cols * rows * 4);
  for (let y = 0, cell = 0; y < rows; y++)
    for (let x = 0; x < cols; x++, cell++) {
      const c = color(cell, x, y);
      // Typed-array assignment of a missing channel historically coerced it
      // to zero; keep that behavior for a short color tuple.
      data[cell * 4] = c[0] ?? 0;
      data[cell * 4 + 1] = c[1] ?? 0;
      data[cell * 4 + 2] = c[2] ?? 0;
      data[cell * 4 + 3] = 255;
    }
  return { width: cols, height: rows, data };
}

function cellsFor(frame: Pixels, cols: number, factor = 1): number {
  return Math.max(1, Math.floor((frame.height / frame.width) * cols * factor));
}

const photo: CamFilter = (painter, frame) => {
  const at = fit(frame.width, frame.height);
  painter.clear(BLACK);
  drawMirrored(painter, frame, at, SMOOTH);
  return at;
};

const ascii: CamFilter = (painter, frame, detail) => {
  const cols = clamp(detail, 30, 220),
    rows = cellsFor(frame, cols, 0.5),
    rgb = sample(frame, cols, rows);
  const gridWidth = cols * ASCII_CELL_WIDTH,
    gridHeight = rows * ASCII_CELL_HEIGHT,
    at = fit(gridWidth, gridHeight),
    scale = at.width / gridWidth;
  painter.clear(BLACK);
  painter.save();
  painter.translate(at.x, at.y);
  painter.scale(scale, scale);
  // One glyph a cell, at the cell's own place: the grid holds whatever the
  // face's advances are. Spaces (the darkest cells) draw nothing.
  const last = ASCII_RAMP.length - 1;
  for (let y = 0; y < rows; y++) {
    const baseline = y * ASCII_CELL_HEIGHT + ASCII_BASELINE;
    for (let x = 0; x < cols; x++) {
      const glyph =
        ASCII_RAMP[last - Math.min(last, ((luminance(rgb, y * cols + x) / 255) * last) | 0)];
      if (glyph !== undefined && glyph !== " ")
        painter.drawText(glyph, x * ASCII_CELL_WIDTH, baseline, ASCII_INK, ASCII_FONT);
    }
  }
  painter.restore();
  return at;
};

const blocks: CamFilter = (painter, frame, detail) => {
  const cols = clamp(detail * 0.6, 24, 160),
    rows = cellsFor(frame, cols),
    rgb = sample(frame, cols, rows),
    at = fit(cols, rows);
  painter.clear(BLACK);
  painter.drawPixelsRect(
    cellPixels(cols, rows, (cell) => rgb.subarray(cell * 3, cell * 3 + 3)),
    at,
    CRISP,
  );
  return at;
};

const dither: CamFilter = (painter, frame, detail) => {
  const cols = clamp(detail * 2, 120, 480),
    rows = cellsFor(frame, cols),
    rgb = sample(frame, cols, rows),
    at = fit(cols, rows);
  painter.clear(BLACK);
  painter.drawPixelsRect(
    cellPixels(cols, rows, (cell, x, y) => {
      const threshold = BAYER4[(y & 3) * 4 + (x & 3)];
      const v = threshold !== undefined && luminance(rgb, cell) / 255 > threshold ? 255 : 0;
      return [v, v, v];
    }),
    at,
    CRISP,
  );
  return at;
};

const gameboy: CamFilter = (painter, frame, detail) => {
  const cols = clamp(detail * 1.6, 100, 240),
    rows = cellsFor(frame, cols),
    rgb = sample(frame, cols, rows),
    at = fit(cols, rows);
  painter.clear(BLACK);
  painter.drawPixelsRect(
    cellPixels(cols, rows, (cell) => {
      const color = GB_PALETTE[Math.min(3, (luminance(rgb, cell) / 64) | 0)];
      if (color === undefined) throw new RangeError("Game Boy palette index is out of range");
      return color;
    }),
    at,
    CRISP,
  );
  return at;
};

const crt: CamFilter = (painter, frame) => {
  const at = photo(painter, frame, 0);
  // Every other scanline of the frame dimmed, then a green screen-blend tint.
  const line = at.height / frame.height;
  for (let y = at.y; y < at.y + at.height; y += 2 * line)
    painter.drawRect(at.x, y, at.width, line, SCANLINE);
  painter.drawRect(at.x, at.y, at.width, at.height, CRT_TINT);
  return at;
};

export const FILTERS: readonly {
  id: string;
  label: string;
  pixelated: boolean;
  paint: CamFilter;
}[] = [
  { id: "photo", label: "PHOTO", pixelated: false, paint: photo },
  { id: "ascii", label: "ASCII", pixelated: true, paint: ascii },
  { id: "blocks", label: "BLOCKS", pixelated: true, paint: blocks },
  { id: "dither", label: "DITHER", pixelated: true, paint: dither },
  { id: "gameboy", label: "GAMEBOY", pixelated: true, paint: gameboy },
  { id: "crt", label: "CRT", pixelated: false, paint: crt },
];

/** The filter a fresh Cam starts on. */
export const DEFAULT_FILTER_ID = "ascii";

const KEEP_PERSON = new Paint().blendMode("destinationIn");
const CHROMA_GREEN = new Paint().color(Color.hex("#00b140")).blendMode("destinationOver");

/** Keeps only the person (`mask`'s alpha) inside what a filter drew (`at`),
 *  over chroma green. */
export function paintNoBg(painter: Painter, mask: Pixels, at: Bounds): void {
  drawMirrored(painter, mask, at, KEEP_PERSON);
  painter.drawRect(at.x, at.y, at.width, at.height, CHROMA_GREEN);
}

export function filterById(id: string) {
  return FILTERS.find((f) => f.id === id) || FILTERS[0];
}
