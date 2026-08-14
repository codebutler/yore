// yorewm-blit.ts — SURFACE_FLUSH pixel conversion (pure, DOM-free, bun-tested).
//
// Wine hands us BGRA32 (BI_RGB, so the 4th byte is padding — often 0), and
// ImageData wants RGBA with a real alpha. The conversion runs inside
// rootless-paint-worker.ts (off the main thread) so a large dirty rect never
// blocks the desktop or the /dev/yorewm servicer's reply path. Callers pass an
// ImageData backing array the worker owns.
//
// Convert a whole pixel at a time through Uint32Array views when the buffers
// are 4-byte aligned, falling back to the byte loop when they aren't. Both
// paths must produce IDENTICAL bytes — that equivalence is the test.

/** Byte offsets are little-endian: a u32 read of [B,G,R,X] is 0xXXRRGGBB. */
function swizzleWord(s: number): number {
  // → little-endian [R,G,B,255] = 0xFF<<24 | B<<16 | G<<8 | R
  return (0xff000000 | ((s & 0x000000ff) << 16) | (s & 0x0000ff00) | ((s >>> 16) & 0xff)) >>> 0;
}

/**
 * Convert a BGRA32 dirty rect into an RGBA ImageData backing array.
 *
 * @param pixels  source BGRA32 bytes (row-major, `pitch` bytes per row)
 * @param pitch   source stride in bytes
 * @param x,y,w,h destination rect (already clamped by the caller)
 * @param out     destination RGBA bytes (an ImageData `.data`)
 * @param iw      destination image width in pixels
 */
export function blitBgraToRgba(
  pixels: Uint8Array,
  pitch: number,
  x: number,
  y: number,
  w: number,
  h: number,
  out: Uint8ClampedArray,
  iw: number,
): void {
  if (w <= 0 || h <= 0) return;

  // Fast path needs both sides word-aligned. `out` is an ImageData buffer so
  // dst is always a multiple of 4; the source only qualifies when its own
  // byteOffset and stride are too.
  const aligned = (pixels.byteOffset & 3) === 0 && (pitch & 3) === 0 && (out.byteOffset & 3) === 0;
  if (aligned) {
    const src32 = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.byteLength >>> 2);
    const out32 = new Uint32Array(out.buffer, out.byteOffset, out.byteLength >>> 2);
    const srcStride = pitch >>> 2;
    for (let row = 0; row < h; row++) {
      const srcRow = row * srcStride;
      // Bail this row (and the rest) if the source is short — matches the
      // scalar path's `break`, which guards a truncated final frame.
      if ((srcRow + w) * 4 > pixels.byteLength) break;
      const dstRow = (y + row) * iw + x;
      for (let col = 0; col < w; col++) {
        out32[dstRow + col] = swizzleWord(src32[srcRow + col]!);
      }
    }
    return;
  }

  for (let row = 0; row < h; row++) {
    let src = row * pitch;
    let dst = ((y + row) * iw + x) * 4;
    if (src + w * 4 > pixels.byteLength) break;
    for (let col = 0; col < w; col++) {
      out[dst] = pixels[src + 2]!; // R
      out[dst + 1] = pixels[src + 1]!; // G
      out[dst + 2] = pixels[src]!; // B
      // Wine BI_RGB is XRGB — alpha is often 0. Force opaque like wineandroid /
      // winewayland non-layered paths so pixels don't composite away.
      out[dst + 3] = 255;
      src += 4;
      dst += 4;
    }
  }
}
