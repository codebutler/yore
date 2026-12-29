// A machine's picture as QEMU holds it, to the RGBA a canvas is given.
import type { MachineRect } from "../../../machine-host.ts";

export interface Frame {
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** Bytes from one line to the next. */
  readonly stride: number;
  /** Pixman's name of the format: bits, order, and the bits of each colour. */
  readonly format: number;
}

/** The orders QEMU's screens have: blue in the lowest bits, or red. */
const [BLUE_FIRST, RED_FIRST] = [2, 3];

interface Layout {
  readonly bytes: number;
  /** Where red, green and blue start, and how many bits each has. */
  readonly at: readonly [number, number, number];
  readonly bits: readonly [number, number, number];
}

/** Null for a format no screen of QEMU's has. */
export function layoutOf(format: number): Layout | null {
  const bytes = format >>> 27;
  const order = (format >>> 16) & 0x3f;
  const [red, green, blue] = [(format >>> 8) & 15, (format >>> 4) & 15, format & 15];
  if (bytes < 2 || bytes > 4 || !red || !green || !blue || red + green + blue > bytes * 8)
    return null;
  const bits = [red, green, blue] as const;
  if (order === BLUE_FIRST) return { bytes, bits, at: [blue + green, blue, 0] };
  if (order === RED_FIRST) return { bytes, bits, at: [0, red, red + green] };
  return null;
}

/** `part` inside a picture of this size; null when nothing of it is. */
export function clip(
  part: MachineRect,
  { width, height }: { readonly width: number; readonly height: number },
): MachineRect | null {
  const x = Math.max(0, part.x);
  const y = Math.max(0, part.y);
  const right = Math.min(width, part.x + part.width);
  const bottom = Math.min(height, part.y + part.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function union(a: MachineRect | null, b: MachineRect): MachineRect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** `part` of `frame` as RGBA without gaps; it has to be inside. */
export function readPixels(
  { bytes, stride, format }: Frame,
  part: MachineRect,
): Uint8ClampedArray<ArrayBuffer> {
  const layout = layoutOf(format);
  const pixels = new Uint8ClampedArray(part.width * part.height * 4);
  if (!layout) return pixels;
  const { at, bits } = layout;
  const size = layout.bytes;
  const words = new Uint32Array(pixels.buffer);
  if (size === 4 && at[0] === 16 && at[1] === 8 && at[2] === 0 && bits[0] === 8) {
    // What almost all are: red and blue change places.
    for (let line = 0, to = 0; line < part.height; line++) {
      let from = (part.y + line) * stride + part.x * 4;
      for (let i = 0; i < part.width; i++, from += 4, to++)
        words[to] =
          (0xff000000 |
            ((bytes[from] ?? 0) << 16) |
            ((bytes[from + 1] ?? 0) << 8) |
            (bytes[from + 2] ?? 0)) >>>
          0;
    }
    return pixels;
  }
  const most = bits.map((each) => (1 << each) - 1);
  for (let line = 0, to = 0; line < part.height; line++) {
    let from = (part.y + line) * stride + part.x * size;
    for (let i = 0; i < part.width; i++, from += size, to += 4) {
      let pixel = 0;
      for (let byte = size - 1; byte >= 0; byte--) pixel = pixel * 256 + (bytes[from + byte] ?? 0);
      for (let colour = 0; colour < 3; colour++) {
        const full = most[colour] ?? 1;
        pixels[to + colour] = (((pixel >>> (at[colour] ?? 0)) & full) * 255) / full;
      }
      pixels[to + 3] = 255;
    }
  }
  return pixels;
}
