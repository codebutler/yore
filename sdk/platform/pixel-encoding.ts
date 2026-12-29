import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";

export interface PixelEncoding {
  readonly type: "image/png" | "image/jpeg" | "image/webp";
  readonly quality?: number;
}

/** The platform's image encoder. Browser and native hosts own their codecs. */
export type PixelEncoder = (pixels: CanvasPixels, encoding: PixelEncoding) => Promise<Blob>;

export interface PixelEncodingHost {
  encodePixels: PixelEncoder;
}

let host: PixelEncodingHost | null = null;

export function bindPixelEncodingHost(selected: PixelEncodingHost): () => void {
  if (host) throw new Error("Pixel encoding host is already bound");
  host = selected;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (host === selected) host = null;
  };
}

/** Whether this host bound an encoder (a caller skips the work otherwise). */
export function hasPixelEncoder(): boolean {
  return host !== null;
}

/** Encode a pixel snapshot without exposing a browser canvas or native image. */
export function encodePixels(pixels: CanvasPixels, encoding: PixelEncoding): Promise<Blob> {
  if (!host) return Promise.reject(new Error("Pixel encoding host is not bound"));
  return host.encodePixels(pixels, encoding);
}
