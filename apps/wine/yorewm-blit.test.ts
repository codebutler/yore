import { describe, expect, test } from "bun:test";
import { blitBgraToRgba } from "./yorewm-blit.ts";

// The scalar reference — byte-for-byte what rootless-host.ts's blitFlush did
// before the word-at-a-time fast path. The fast path must be INDISTINGUISHABLE
// from this, or a guest's pixels change.
function referenceBlit(
  pixels: Uint8Array,
  pitch: number,
  x: number,
  y: number,
  w: number,
  h: number,
  out: Uint8ClampedArray,
  iw: number,
): void {
  for (let row = 0; row < h; row++) {
    let src = row * pitch;
    let dst = ((y + row) * iw + x) * 4;
    if (src + w * 4 > pixels.byteLength) break;
    for (let col = 0; col < w; col++) {
      out[dst] = pixels[src + 2]!;
      out[dst + 1] = pixels[src + 1]!;
      out[dst + 2] = pixels[src]!;
      out[dst + 3] = 255;
      src += 4;
      dst += 4;
    }
  }
}

function makeSource(w: number, h: number, pitch: number, offset = 0): Uint8Array {
  const buf = new ArrayBuffer(offset + pitch * h + 64);
  const px = new Uint8Array(buf, offset, pitch * h);
  for (let i = 0; i < px.length; i++) px[i] = (i * 7 + (i >> 3)) & 0xff;
  return px;
}

describe("blitBgraToRgba", () => {
  test("word fast path matches the scalar reference exactly", () => {
    const iw = 37;
    const ih = 21;
    const w = 20;
    const h = 11;
    const pitch = w * 4;
    const pixels = makeSource(w, h, pitch);

    const got = new Uint8ClampedArray(iw * ih * 4);
    const want = new Uint8ClampedArray(iw * ih * 4);
    blitBgraToRgba(pixels, pitch, 5, 3, w, h, got, iw);
    referenceBlit(pixels, pitch, 5, 3, w, h, want, iw);
    expect(Array.from(got)).toEqual(Array.from(want));
  });

  test("padded pitch (stride > width) matches the reference", () => {
    const iw = 40;
    const w = 13;
    const h = 9;
    const pitch = w * 4 + 12; // real Wine surfaces are stride-padded
    const pixels = makeSource(w, h, pitch);

    const got = new Uint8ClampedArray(iw * 20 * 4);
    const want = new Uint8ClampedArray(iw * 20 * 4);
    blitBgraToRgba(pixels, pitch, 2, 1, w, h, got, iw);
    referenceBlit(pixels, pitch, 2, 1, w, h, want, iw);
    expect(Array.from(got)).toEqual(Array.from(want));
  });

  test("unaligned source byteOffset falls back and still matches", () => {
    const iw = 24;
    const w = 8;
    const h = 4;
    const pitch = w * 4;
    // byteOffset 2 → not word aligned, so the u32 view is illegal here.
    const pixels = makeSource(w, h, pitch, 2);
    expect(pixels.byteOffset & 3).not.toBe(0);

    const got = new Uint8ClampedArray(iw * 10 * 4);
    const want = new Uint8ClampedArray(iw * 10 * 4);
    blitBgraToRgba(pixels, pitch, 1, 1, w, h, got, iw);
    referenceBlit(pixels, pitch, 1, 1, w, h, want, iw);
    expect(Array.from(got)).toEqual(Array.from(want));
  });

  test("alpha is forced opaque even when the source pads with 0", () => {
    const pitch = 4;
    const pixels = new Uint8Array([0x11, 0x22, 0x33, 0x00]); // B,G,R,X=0
    const out = new Uint8ClampedArray(4);
    blitBgraToRgba(pixels, pitch, 0, 0, 1, 1, out, 1);
    // R=0x33, G=0x22, B=0x11, A=255
    expect(Array.from(out)).toEqual([0x33, 0x22, 0x11, 255]);
  });

  test("a truncated final row stops without reading out of bounds", () => {
    const pitch = 16; // 4 px/row
    const pixels = new Uint8Array(pitch + 8); // row 0 full, row 1 short
    for (let i = 0; i < pixels.length; i++) pixels[i] = i & 0xff;
    const got = new Uint8ClampedArray(4 * 4 * 4);
    const want = new Uint8ClampedArray(4 * 4 * 4);
    blitBgraToRgba(pixels, pitch, 0, 0, 4, 2, got, 4);
    referenceBlit(pixels, pitch, 0, 0, 4, 2, want, 4);
    expect(Array.from(got)).toEqual(Array.from(want));
  });

  test("zero-size rects are a no-op", () => {
    const out = new Uint8ClampedArray(16);
    blitBgraToRgba(new Uint8Array(16), 16, 0, 0, 0, 4, out, 2);
    blitBgraToRgba(new Uint8Array(16), 16, 0, 0, 4, 0, out, 2);
    expect(Array.from(out)).toEqual(Array.from({ length: 16 }, () => 0));
  });
});
