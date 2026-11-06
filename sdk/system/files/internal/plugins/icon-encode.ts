// RGBA → compressed PNG data URL for plugin-extracted file icons. The
// existing portable encoder preserves pixels in browser, Bun and workers;
// each realm supplies its compression host, without a canvas dependency.
//
// Bounded main-thread preprocessing: Mac families are 16/32 pixels and
// the ICO decoder rejects dimensions above 256. Compression is asynchronous.
import { compressedPngBytesFromRgba } from "../../../../platform/pixels-png.ts";

export async function rgbaToDataUrl(
  rgba: Uint8ClampedArray<ArrayBuffer>,
  width: number,
  height: number,
): Promise<string | null> {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 256 ||
    height > 256 ||
    width * height * 4 !== rgba.length
  )
    return null;
  // Invalid images remain absent. A missing host or compression failure is
  // reported explicitly rather than silently discarding a valid file icon.
  const png = await compressedPngBytesFromRgba(width, height, rgba);
  let binary = "";
  for (let offset = 0; offset < png.length; offset += 8192)
    binary += String.fromCharCode(...png.subarray(offset, offset + 8192));
  return `data:image/png;base64,${btoa(binary)}`;
}
