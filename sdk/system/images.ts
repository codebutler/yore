// Image re-encoding for programs: decode an image Blob, bound its size, and
// encode it again (Chirp's post attachments). The public, typed face of the
// platform's canvas mechanism, so an app never imports sdk/platform for it.

import { scaleImage as platformScaleImage } from "../platform/blob.ts";

/** A re-encoded image and its pixel size. */
export interface ScaledImage {
  blob: Blob;
  width: number;
  height: number;
}

/** How to re-encode: the longest edge's bound, the output mime, its quality. */
export interface ScaleImageOptions {
  maxDim: number;
  type?: string;
  quality?: number;
}

/** Downscale an image Blob so its longest edge is at most `maxDim` (never
 *  upscaled) and re-encode it as `type` (JPEG by default) at `quality`. */
export function scaleImage(source: Blob, options: ScaleImageOptions): Promise<ScaledImage> {
  return platformScaleImage(source, options);
}

/** Encode a guest framebuffer as PNG without a browser canvas. */
export { pngBytesFromRgba } from "../platform/pixels-png.ts";
