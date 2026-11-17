// pdf.js in a module worker, drawing pages into pixels for `PdfEngine.rasterize`
// (vendors/pdfjs.ts): the whole display layer — operator lists, glyphs, image
// decoding, the canvas work — runs here, off the page's thread, onto an
// OffscreenCanvas whose pixels are transferred back. It opens its own copy of
// a document the first time one of its pages is asked for.
//
// Protocol: { id, type: "render", doc, bytes?, password?, page, scale } →
// { id, width, height, data } (data transferred) or { id, error };
// { type: "close", doc } releases a document.

import { installPdfjsShims } from "./pdfjs-shims.ts";

interface PdfViewport {
  readonly width: number;
  readonly height: number;
}
interface PdfPage {
  getViewport(o: { scale: number }): PdfViewport;
  render(o: { canvasContext: OffscreenCanvasRenderingContext2D; viewport: PdfViewport }): {
    promise: Promise<void>;
  };
  cleanup(): void;
}
interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  destroy(): Promise<void>;
}
interface PdfjsModule {
  getDocument: (this: void, o: Record<string, unknown>) => { promise: Promise<PdfDoc> };
  GlobalWorkerOptions: { workerSrc: string };
}

type Request =
  | {
      readonly id: number;
      readonly type: "render";
      readonly doc: number;
      readonly bytes?: Uint8Array;
      readonly password?: string | null;
      readonly page: number;
      readonly scale: number;
    }
  | { readonly type: "close"; readonly doc: number };

/** The worker's global scope: what this file uses of it. */
const scope = self as unknown as {
  fonts: unknown;
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
const VENDOR = new URL("../../../vendor/pdfjs/", import.meta.url);
const ASSET_URLS = {
  wasmUrl: new URL("wasm/", VENDOR).href,
  iccUrl: new URL("iccs/", VENDOR).href,
  standardFontDataUrl: new URL("standard_fonts/", VENDOR).href,
};

/** pdf.js's own canvases (patterns, masks, groups), made off-document. */
class OffscreenCanvasFactory {
  create(width: number, height: number) {
    if (width <= 0 || height <= 0) throw new Error("Invalid canvas size");
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext("2d", { willReadFrequently: true }) };
  }
  reset(target: { canvas: OffscreenCanvas | null }, width: number, height: number) {
    if (!target.canvas) throw new Error("Canvas is not specified");
    target.canvas.width = width;
    target.canvas.height = height;
  }
  destroy(target: { canvas: OffscreenCanvas | null; context: unknown }) {
    if (target.canvas) target.canvas.width = target.canvas.height = 0;
    target.canvas = null;
    target.context = null;
  }
}

/** No SVG filters off-document: transfer functions draw unfiltered. */
class NoFilterFactory {
  addFilter() {
    return "none";
  }
  addHCMFilter() {
    return "none";
  }
  addAlphaFilter() {
    return "none";
  }
  addLuminosityFilter() {
    return "none";
  }
  addHighlightHCMFilter() {
    return "none";
  }
  destroy() {}
}

let module: Promise<PdfjsModule> | null = null;
function pdfjs(): Promise<PdfjsModule> {
  module ??= (async () => {
    installPdfjsShims();
    const loaded = (await import("../../../vendor/pdfjs/pdfjs.mjs")) as unknown as PdfjsModule;
    loaded.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.mjs", VENDOR).href;
    return loaded;
  })();
  return module;
}

const documents = new Map<number, Promise<PdfDoc>>();

async function open(
  doc: number,
  bytes: Uint8Array | undefined,
  password: string | null | undefined,
): Promise<PdfDoc> {
  let opened = documents.get(doc);
  if (!opened) {
    if (!bytes) throw new Error(`PDF document ${String(doc)} is not open in the raster worker`);
    opened = pdfjs().then(
      ({ getDocument }) =>
        getDocument({
          data: bytes,
          ...(password ? { password } : {}),
          ...ASSET_URLS,
          CanvasFactory: OffscreenCanvasFactory,
          FilterFactory: NoFilterFactory,
          // Font faces load into the worker's own FontFaceSet.
          ownerDocument: { fonts: scope.fonts },
          isOffscreenCanvasSupported: true,
        }).promise,
    );
    documents.set(doc, opened);
    opened.catch(() => {
      if (documents.get(doc) === opened) documents.delete(doc);
    });
  }
  return opened;
}

async function handleMessage(event: MessageEvent<Request>): Promise<void> {
  const request = event.data;
  if (request.type === "close") {
    const opened = documents.get(request.doc);
    documents.delete(request.doc);
    void opened?.then((doc) => doc.destroy()).catch(() => {});
    return;
  }
  try {
    const doc = await open(request.doc, request.bytes, request.password);
    const page = await doc.getPage(request.page + 1);
    const viewport = page.getViewport({ scale: request.scale });
    const width = Math.max(1, Math.floor(viewport.width));
    const height = Math.max(1, Math.floor(viewport.height));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    if (!context) throw new Error("No 2D context in the PDF raster worker");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    await page.render({ canvasContext: context, viewport }).promise;
    page.cleanup();
    const data = context.getImageData(0, 0, width, height).data;
    scope.postMessage({ id: request.id, width, height, data: data.buffer }, [data.buffer]);
  } catch (error) {
    const fields = error as { message?: unknown } | null | undefined;
    // Keep native String coercion of foreign failure messages, including thrown identity.
    scope.postMessage({ id: request.id, error: String(fields?.message ?? error) });
  }
}

scope.onmessage = (event) => {
  handleMessage(event).catch((error: unknown) => {
    // A failed response post cannot report through the same port. Preserve
    // its original failure on the worker's uncaught-error channel instead.
    queueMicrotask(() => {
      throw error;
    });
  });
};
