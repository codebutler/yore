// The browser thumbnail engine's worker: decodes and draws every thumbnail
// off the page's thread (browser-thumbnails.ts is its client). Each request
// is `{ id, size, source }`, answered with `{ id, started }` as it begins (the
// client counts its time from there), then `{ id, pixels }` (transferred) or
// `{ id, pixels: null }` when the content does not decode, `{ id, error }`
// when drawing failed.

import { unpacksSmall } from "./drawing/unpacks-small.ts";
import type { CanvasPixels } from "./renderer/canvas-values-contract.ts";
import { pageLines } from "./page-text.ts";
import {
  fitInside,
  GREEK_LINES,
  greekBars,
  openingLines,
  pageSize,
  sprocketHoles,
} from "./thumbnail-layout.ts";

export type WorkerThumbnailSource =
  | { readonly kind: "image"; readonly bytes: Blob; readonly finished?: boolean }
  | { readonly kind: "video"; readonly frame: ImageBitmap }
  | { readonly kind: "page"; readonly pixels: CanvasPixels }
  | { readonly kind: "text"; readonly bytes: Blob; readonly page?: boolean };

export interface ThumbnailWorkerRequest {
  readonly id: number;
  readonly size: number;
  readonly source: WorkerThumbnailSource;
  readonly untrusted: boolean;
}

type Context = OffscreenCanvasRenderingContext2D;

// The paper and frame are the picture's own colours, not the theme's: a
// page is white whichever mode the desktop is in.
const FRAME = "rgba(128, 128, 128, 0.75)";
const PAPER = "#ffffff";
const INK = "rgba(0, 0, 0, 0.42)";
const INK_HEADING = "rgba(0, 0, 0, 0.7)";
const FILM = "#1a1a1a";
const SPROCKET = "rgba(255, 255, 255, 0.85)";

function canvas(width: number, height: number): { canvas: OffscreenCanvas; ctx: Context } {
  const surface = new OffscreenCanvas(width, height);
  const ctx = surface.getContext("2d");
  if (!ctx) throw new Error("Thumbnail worker has no 2d context");
  return { canvas: surface, ctx };
}

function frame(ctx: Context, width: number, height: number): void {
  ctx.strokeStyle = FRAME;
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
}

function read(ctx: Context, width: number, height: number): CanvasPixels {
  return { width, height, data: ctx.getImageData(0, 0, width, height).data };
}

function picture(bitmap: ImageBitmap, size: number, edge: "frame" | "film" | null): CanvasPixels {
  const { width, height } = fitInside(bitmap.width, bitmap.height, size);
  const { ctx } = canvas(width, height);
  // A picture smaller than its square (an icon, pixel art) is enlarged
  // block by block; a larger one, or a thumbnail made already, is smoothed.
  ctx.imageSmoothingEnabled = edge === null || bitmap.width >= width;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  if (edge === "film") {
    const band = Math.max(2, Math.round(height * 0.13));
    ctx.fillStyle = FILM;
    ctx.fillRect(0, 0, width, band);
    ctx.fillRect(0, height - band, width, band);
    const { xs, size: hole } = sprocketHoles(width, band);
    ctx.fillStyle = SPROCKET;
    const inset = Math.round((band - hole) / 2);
    for (const x of xs) {
      ctx.fillRect(x, inset, hole, hole);
      ctx.fillRect(x, height - band + inset, hole, hole);
    }
  } else if (edge === "frame") frame(ctx, width, height);
  return read(ctx, width, height);
}

async function page(pixels: CanvasPixels, size: number): Promise<CanvasPixels> {
  const image = new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height);
  const bitmap = await createImageBitmap(image);
  try {
    const { width, height } = fitInside(bitmap.width, bitmap.height, size);
    const { ctx } = canvas(width, height);
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);
    frame(ctx, width, height);
    return read(ctx, width, height);
  } finally {
    bitmap.close();
  }
}

function text(lines: readonly string[], size: number): CanvasPixels {
  const { width, height } = pageSize(size);
  const { ctx } = canvas(width, height);
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, width, height);
  for (const bar of greekBars(lines, width, height)) {
    ctx.fillStyle = bar.heading ? INK_HEADING : INK;
    ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
  }
  frame(ctx, width, height);
  return read(ctx, width, height);
}

async function render({
  source,
  size,
  untrusted,
}: ThumbnailWorkerRequest): Promise<CanvasPixels | null> {
  switch (source.kind) {
    case "image": {
      if (!(await unpacksSmall(source.bytes, untrusted))) return null;
      let bitmap: ImageBitmap;
      try {
        bitmap = await createImageBitmap(source.bytes);
      } catch {
        return null; // not a format this browser decodes
      }
      try {
        return picture(bitmap, size, source.finished ? null : "frame");
      } finally {
        bitmap.close();
      }
    }
    case "video":
      try {
        return picture(source.frame, size, "film");
      } finally {
        source.frame.close();
      }
    case "page":
      return page(source.pixels, size);
    case "text": {
      const words = await source.bytes.text();
      return text(source.page ? pageLines(words, GREEK_LINES) : openingLines(words), size);
    }
  }
}

self.onmessage = async ({ data }: MessageEvent<ThumbnailWorkerRequest>) => {
  const { id } = data;
  self.postMessage({ id, started: true });
  try {
    const pixels = await render(data);
    if (pixels) self.postMessage({ id, pixels }, { transfer: [pixels.data.buffer] });
    else self.postMessage({ id, pixels: null });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
