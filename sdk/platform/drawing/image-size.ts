// The pixel size an encoded image declares in its header (PNG, GIF, JPEG,
// WebP), read without decoding it — so a Bitmap knows its size before any
// surface (and its decoder) exists in the thread. Pure. It is what the file
// claims: a decoder may make something else of one that is made to deceive
// (picture-structure.ts).

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

function byte(b: Uint8Array, i: number): number {
  const value = b[i];
  if (value === undefined) throw new RangeError("Image header byte is outside the buffer");
  return value;
}

const u16be = (b: Uint8Array, i: number) => (byte(b, i) << 8) | byte(b, i + 1);
const u16le = (b: Uint8Array, i: number) => byte(b, i) | (byte(b, i + 1) << 8);
const u24le = (b: Uint8Array, i: number) =>
  byte(b, i) | (byte(b, i + 1) << 8) | (byte(b, i + 2) << 16);
const u32be = (b: Uint8Array, i: number) =>
  byte(b, i) * 0x1000000 + (byte(b, i + 1) << 16) + (byte(b, i + 2) << 8) + byte(b, i + 3);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

/** The size the header declares, or null for bytes that are not a PNG,
 *  GIF, JPEG or WebP image. */
export function imageSize(b: Uint8Array): ImageSize | null {
  if (b.length >= 24 && byte(b, 0) === 0x89 && ascii(b, 1, 3) === "PNG")
    return { width: u32be(b, 16), height: u32be(b, 20) };
  if (b.length >= 10 && ascii(b, 0, 3) === "GIF")
    return { width: u16le(b, 6), height: u16le(b, 8) };
  if (b.length >= 4 && byte(b, 0) === 0xff && byte(b, 1) === 0xd8) {
    // The first start-of-frame marker holds the size.
    for (let i = 2; i + 9 < b.length; ) {
      if (byte(b, i) !== 0xff) return null;
      if (byte(b, i + 1) === 0xff) {
        i++; // any number of these may come before a marker
        continue;
      }
      const marker = byte(b, i + 1);
      const length = u16be(b, i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { width: u16be(b, i + 7), height: u16be(b, i + 5) };
      i += 2 + length;
    }
    return null;
  }
  if (b.length >= 30 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") {
    const chunk = ascii(b, 12, 4);
    if (chunk === "VP8X") return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
    if (chunk === "VP8L") {
      const bits = byte(b, 21) | (byte(b, 22) << 8) | (byte(b, 23) << 16) | (byte(b, 24) << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8 ") return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  return null;
}
