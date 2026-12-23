// A PDF's first page, for its icon. It is drawn in a PDF engine apart from
// the one that shows documents: a file that takes too long ends its engine,
// and an open document must not go with it. One page is drawn at a time, so
// the one that takes too long is known. The engine goes when it has been idle.

import { pdfEngine, type PdfEngine, type PdfEngineApart } from "../../../platform/pdf.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { DRAWING_LIMIT_MS, DrawingOverrun } from "../../../platform/thumbnails.ts";

const IDLE_MS = 30_000;

let apart: PdfEngineApart | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let last: Promise<unknown> = Promise.resolve();

function end(): void {
  void apart?.dispose();
  apart = null;
}

async function draw(
  engine: PdfEngine,
  bytes: Uint8Array,
  px: number,
): Promise<CanvasPixels | null> {
  const doc = await engine.open(bytes, { password: () => Promise.resolve(null) });
  try {
    const first = doc.pageSizes[0];
    if (!first) return null;
    return await engine.rasterize(doc.id, 0, px / Math.max(first.width, first.height, 1));
  } finally {
    doc.close();
  }
}

async function cover(bytes: Uint8Array, px: number): Promise<CanvasPixels | null> {
  clearTimeout(idle);
  apart ??= pdfEngine().apart?.() ?? null;
  if (!apart) return null;
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    // Its start (compiling PDFium) is not the file's doing.
    await apart.ready();
    return await Promise.race([
      draw(apart.engine, bytes, px),
      new Promise<never>((_resolve, reject) => {
        limit = setTimeout(() => {
          reject(new DrawingOverrun());
          end();
        }, DRAWING_LIMIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(limit);
    idle = setTimeout(end, IDLE_MS);
  }
}

/** The first page of a PDF, its long side `px` pixels, or null for none.
 *  Fails with a DrawingOverrun when it took too long. */
export function pdfCover(bytes: Uint8Array, px: number): Promise<CanvasPixels | null> {
  const mine = last.then(() => cover(bytes, px));
  last = mine.catch(() => {});
  return mine;
}
