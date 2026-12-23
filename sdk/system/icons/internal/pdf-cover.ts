// A PDF's first page, for its icon. It is drawn in a PDF engine apart from
// the one that shows documents: a file that takes too long ends its engine,
// and an open document must not go with it. One page is drawn at a time, so
// the one that takes too long is known. The engine goes when it has been idle.
//
// Ending it is a browser's to do. Under Bun a worker that runs WebAssembly
// ends only once that returns, so a page made never to finish keeps a thread
// there, though nothing waits for it any more.

import { pdfEngine, type PdfEngine, type PdfEngineApart } from "../../../platform/pdf.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { DRAWING_LIMIT_MS, DrawingOverrun } from "../../../platform/thumbnails.ts";

const IDLE_MS = 30_000;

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

/** Pages drawn one after another, in an engine of their own. */
class Covers {
  #apart: PdfEngineApart | null = null;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #last: Promise<unknown> = Promise.resolve();

  draw(bytes: Uint8Array, px: number): Promise<CanvasPixels | null> {
    const mine = this.#last.then(() => this.#cover(bytes, px));
    this.#last = mine.catch(() => {});
    return mine;
  }

  readonly #end = (): void => {
    this.#apart?.dispose().catch((error: unknown) => {
      console.warn("[thumbnails] a PDF engine did not end:", error);
    });
    this.#apart = null;
  };

  async #cover(bytes: Uint8Array, px: number): Promise<CanvasPixels | null> {
    clearTimeout(this.#idle);
    const apart = (this.#apart ??= pdfEngine().apart?.() ?? null);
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
            this.#end();
          }, DRAWING_LIMIT_MS);
        }),
      ]);
    } finally {
      clearTimeout(limit);
      this.#idle = setTimeout(this.#end, IDLE_MS);
    }
  }
}

/** The user's own files, and those that may be made to take long. */
const covers = { own: new Covers(), untrusted: new Covers() };

/** The first page of a PDF, its long side `px` pixels, or null for none.
 *  Fails with a DrawingOverrun when it took too long. An `untrusted` file is
 *  drawn apart from the user's own, which never wait for it. */
export function pdfCover(
  bytes: Uint8Array,
  px: number,
  untrusted = false,
): Promise<CanvasPixels | null> {
  return covers[untrusted ? "untrusted" : "own"].draw(bytes, px);
}
