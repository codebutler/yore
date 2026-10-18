import type { PixelEncodingHost } from "../pixel-encoding.ts";
import type { SkiaApi } from "../renderer/skia-api.ts";
import { nativePixelEncoder } from "./skia/pixel-encoding.ts";

/** Bind the native Skia codec to the portable pixel-encoding contract. */
export function createNativePixelEncoding(kit: SkiaApi): PixelEncodingHost {
  return { encodePixels: nativePixelEncoder(kit) };
}
