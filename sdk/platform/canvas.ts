// sdk/platform/canvas.ts — closed image values and platform capabilities.
//
// Pixel encoding and image measurement do not import worker surface transfers.

import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";
import { pngDataUrlFromRgba } from "./pixels-png.ts";

export interface CanvasImageHost {
  dataUrlFromPixels(data: CanvasPixels): string;
  measureImage(src: string): Promise<{ width: number; height: number }>;
}

let imageHost: CanvasImageHost | null = null;
export function bindCanvasImageHost(host: CanvasImageHost): () => void {
  if (imageHost) throw new Error("Canvas image host is already bound");
  imageHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (imageHost === host) imageHost = null;
  };
}

/** Encode a small in-memory bitmap as a synchronous cursor `data:` URL. */
export function dataUrlFromPixels(data: CanvasPixels): string {
  return (
    imageHost?.dataUrlFromPixels(data) ?? pngDataUrlFromRgba(data.width, data.height, data.data)
  );
}

const pixelUrls = new WeakMap<CanvasPixels, string>();
/** `dataUrlFromPixels`, encoded once per pixels value (a glyph repaints often;
 *  a program that changes its image hands over a new value). */
export function cachedDataUrlFromPixels(data: CanvasPixels): string {
  let url = pixelUrls.get(data);
  if (url === undefined) pixelUrls.set(data, (url = dataUrlFromPixels(data)));
  return url;
}

/** The natural size of the image at an address (SVG included), decoded by
 *  the platform's image decoder. */
export function measureImage(src: string): Promise<{ width: number; height: number }> {
  return (
    imageHost?.measureImage(src) ??
    Promise.reject(new Error("measureImage: source requires an image decoder"))
  );
}
