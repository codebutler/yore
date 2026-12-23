// The size a decoder will unpack an encoded picture to, for one that may be
// made to deceive. The size in a header (image-size.ts) is a claim: a decoder
// goes by what it meets on its way, and a file can show a quick reader one
// size and a decoder another. This walks the whole file as a decoder does and
// takes only one that says a single thing all through. What it cannot follow
// to the end, it refuses, so a rare honest file has no size here.

import type { ImageSize } from "./image-size.ts";

/** Thrown, and caught, inside this file: the picture is not taken. */
class Refused extends Error {}

/** Reads numbers, and refuses where the file ends too soon. */
class Bytes {
  readonly length: number;
  readonly #view: DataView;

  constructor(readonly bytes: Uint8Array) {
    this.length = bytes.length;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  #within(at: number, count: number): void {
    if (at + count > this.length) throw new Refused();
  }
  u8(at: number): number {
    this.#within(at, 1);
    return this.#view.getUint8(at);
  }
  u16(at: number, little: boolean): number {
    this.#within(at, 2);
    return this.#view.getUint16(at, little);
  }
  u24le(at: number): number {
    return this.u16(at, true) | (this.u8(at + 2) << 16);
  }
  u32(at: number, little: boolean): number {
    this.#within(at, 4);
    return this.#view.getUint32(at, little);
  }
  text(at: number, count: number): string {
    this.#within(at, count);
    return String.fromCharCode(...this.bytes.subarray(at, at + count));
  }
}

function must(so: boolean): asserts so {
  if (!so) throw new Refused();
}

const same = (a: ImageSize, b: ImageSize) => a.width === b.width && a.height === b.height;

/** A part of an animation, which must lie within the picture. */
function within(whole: ImageSize, left: number, top: number, part: ImageSize): void {
  must(left + part.width <= whole.width && top + part.height <= whole.height);
}

function png(b: Bytes): ImageSize {
  must(b.text(12, 4) === "IHDR" && b.u32(8, false) === 13);
  const size = { width: b.u32(16, false), height: b.u32(20, false) };
  let data = false;
  for (let at = 8; ; ) {
    const length = b.u32(at, false);
    const type = b.text(at + 4, 4);
    if (type === "IEND") break;
    must(type !== "IHDR" || at === 8);
    if (type === "IDAT") data = true;
    if (type === "fcTL")
      within(size, b.u32(at + 20, false), b.u32(at + 24, false), {
        width: b.u32(at + 12, false),
        height: b.u32(at + 16, false),
      });
    at += 12 + length;
  }
  must(data);
  return size;
}

function jpeg(b: Bytes): ImageSize {
  let size: ImageSize | null = null;
  for (let at = 2; ; ) {
    must(b.u8(at) === 0xff);
    // Any number of these may come before a marker.
    while (b.u8(at + 1) === 0xff) at++;
    const marker = b.u8(at + 1);
    // Not in a header: a marker with nothing after it, a line count that
    // comes later, another picture's start.
    must(marker >= 0xc0 && !(marker >= 0xd0 && marker <= 0xd9) && marker !== 0xdc);
    if (marker === 0xda) break; // the picture itself begins
    const length = b.u16(at + 2, false);
    must(length >= 2);
    if (marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      must(!size && length >= 11);
      size = { width: b.u16(at + 7, false), height: b.u16(at + 5, false) };
    }
    at += 2 + length;
  }
  must(!!size);
  return size;
}

function gif(b: Bytes): ImageSize {
  const size = { width: b.u16(6, true), height: b.u16(8, true) };
  const table = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  const pastBlocks = (from: number) => {
    let at = from;
    for (let length = b.u8(at); length; length = b.u8(at)) at += 1 + length;
    return at + 1;
  };
  let frames = 0;
  for (let at = 13 + table(b.u8(10)); ; ) {
    const kind = b.u8(at);
    if (kind === 0x3b) break;
    if (kind === 0x21) at = pastBlocks(at + 2);
    else {
      must(kind === 0x2c);
      // A decoder makes the picture larger for a frame that does not fit.
      within(size, b.u16(at + 1, true), b.u16(at + 3, true), {
        width: b.u16(at + 5, true),
        height: b.u16(at + 7, true),
      });
      frames++;
      at = pastBlocks(at + 11 + table(b.u8(at + 9)));
    }
  }
  must(frames > 0);
  return size;
}

function webp(b: Bytes): ImageSize {
  const end = b.u32(4, true) + 8;
  must(end <= b.length);
  /** The one picture among the chunks from `from` to `to`. */
  const still = (from: number, to: number, canvas: ImageSize | null): ImageSize | null => {
    let size: ImageSize | null = null;
    for (let at = from; at < to; ) {
      const type = b.text(at, 4);
      const length = b.u32(at + 4, true);
      const data = at + 8;
      must(data + length <= to);
      if (type === "VP8 " || type === "VP8L") {
        must(!size);
        if (type === "VP8 ") {
          must(b.u24le(data + 3) === 0x2a019d);
          size = { width: b.u16(data + 6, true) & 0x3fff, height: b.u16(data + 8, true) & 0x3fff };
        } else {
          must(b.u8(data) === 0x2f);
          const bits = b.u32(data + 1, true);
          size = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
        }
      } else if (type === "ANMF") {
        must(!!canvas);
        const part = { width: b.u24le(data + 6) + 1, height: b.u24le(data + 9) + 1 };
        within(canvas, b.u24le(data) * 2, b.u24le(data + 3) * 2, part);
        const inside = still(data + 16, data + length, null);
        must(!!inside && same(inside, part));
        moves = true;
      } else must(type !== "VP8X");
      at = data + length + (length % 2);
    }
    return size;
  };
  let moves = false;
  if (b.text(12, 4) !== "VP8X") {
    const size = still(12, end, null);
    must(!!size);
    return size;
  }
  must(b.u32(16, true) === 10);
  const canvas = { width: b.u24le(24) + 1, height: b.u24le(27) + 1 };
  const size = still(30, end, canvas);
  must(size ? same(size, canvas) : moves);
  return canvas;
}

/** The size `bytes`, the whole of a PNG, JPEG, GIF or WebP picture, unpacks
 *  to, or null for one that is anything else, is cut off, or says more than
 *  one thing about it. */
export function decodedSize(bytes: Uint8Array): ImageSize | null {
  const b = new Bytes(bytes);
  try {
    const start = b.text(0, 4);
    const size =
      start === "\x89PNG" && b.text(4, 4) === "\r\n\x1a\n"
        ? png(b)
        : start.startsWith("\xff\xd8")
          ? jpeg(b)
          : start === "GIF8"
            ? gif(b)
            : start === "RIFF" && b.text(8, 4) === "WEBP"
              ? webp(b)
              : null;
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
}
