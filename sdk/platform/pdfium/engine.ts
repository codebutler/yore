// The PDF engine every host binds: PDFium, compiled to WebAssembly
// (vendor/pdfium), behind a module worker so parsing, text extraction and
// page drawing never block the thread that shows them. The browser, the
// native macOS desktop and iOS run the same module.
//
// The worker comes from the host's workerHost() and starts with the first
// request; a packaged Bun app's build compiles worker.ts in (module-workers.ts
// reads the start below). A worker that dies fails what it was doing, and the
// next request starts another (the documents the dead one held are gone, and
// say so).
//
// With the persistent flag `yore.pdfium.debug` = "1" (localStorage in the
// browser, the desktop's preferences natively) or `debug`, it logs as
// `[pdfium]` how long the worker took to start (and compile PDFium), each
// document opened, and each page drawn: its size, the time PDFium took to
// draw it, and the round trip.

import { PdfOpenError } from "../pdf.ts";
import type {
  PdfDocument,
  PdfDocumentId,
  PdfEngine,
  PdfEngineApart,
  PdfOpenOptions,
  PdfOutlineEntry,
  PdfPageSize,
  PdfTextRun,
} from "../pdf.ts";
import type { CanvasPixels } from "../renderer/canvas-values-contract.ts";
import { debugFlag } from "../perf-debug.ts";
import { workerHost, type OwnedWorker } from "../worker-host.ts";
import type { PdfiumOpenReply, PdfiumRaster } from "./worker.ts";

interface Running {
  /** The host's worker: its signal aborts when the thread stops (or the
   *  host is released), and `dispose()` settles once it has exited. */
  readonly owned: OwnedWorker;
  /** PDFium loaded (or why it did not). */
  readonly ready: Promise<boolean>;
  /** Requests waiting for this worker's answer. */
  readonly pending: Map<number, { resolve(value: unknown): void; reject(error: Error): void }>;
  /** The documents this worker holds, with their page sizes. */
  readonly documents: Map<PdfDocumentId, readonly PdfPageSize[]>;
}

/** A PDFium engine whose parsing and drawing run in a worker. `debug`
 *  (default: the `yore.pdfium.debug` flag) logs the worker's start, each
 *  open and each page drawn as `[pdfium]`. */
export function createPdfiumEngine(options: { readonly debug?: boolean } = {}): PdfEngineApart {
  const debug = (...values: unknown[]) => {
    if (options.debug ?? debugFlag("yore.pdfium.debug")) console.log("[pdfium]", ...values);
  };
  let running: Running | null = null;
  let nextRequest = 0;
  let disposed = false;
  let disposing: Promise<void> | null = null;

  /** Ends `run`: everything it was answering fails with `error`. */
  const lose = (run: Running, error: Error) => {
    if (running === run) running = null;
    for (const request of run.pending.values()) request.reject(error);
    run.pending.clear();
    run.documents.clear();
  };

  function post<T>(
    run: Pick<Running, "owned" | "pending">,
    value: object,
    transfer: Transferable[] = [],
  ): Promise<T> {
    const id = ++nextRequest;
    return new Promise<T>((resolve, reject) => {
      run.pending.set(id, {
        resolve: (result) => {
          resolve(result as T);
        },
        reject,
      });
      run.owned.worker.postMessage({ id, ...value }, transfer);
    });
  }

  const start = (): Running => {
    const owned = workerHost().createModuleWorker(new URL("./worker.ts", import.meta.url));
    const { worker } = owned;
    const pending: Running["pending"] = new Map();
    const began = performance.now();
    const ready = post<boolean>({ owned, pending }, { type: "init" });
    // An open reports an initialization failure to its caller.
    ready.then(
      () => {
        debug(`worker ready in ${(performance.now() - began).toFixed(1)}ms`);
      },
      () => {},
    );
    const run: Running = { owned, ready, pending, documents: new Map() };
    owned.signal.addEventListener(
      "abort",
      () => {
        lose(run, new Error(disposed ? "PDFium engine is disposed" : "PDFium worker stopped"));
      },
      { once: true },
    );
    worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const reply = event.data;
      const request = pending.get(reply.id);
      if (!request) return;
      pending.delete(reply.id);
      if (reply.error !== undefined) request.reject(new Error(reply.error));
      else request.resolve(reply.result);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      lose(run, new Error(`PDFium worker failed: ${event.message || "unknown error"}`));
      void owned.dispose();
    };
    return run;
  };

  /** The running worker, started now if there is none. */
  const current = (): Running => {
    if (disposed) throw new Error("PDFium engine is disposed");
    running ??= start();
    return running;
  };

  /** Asks `run` (by default the current worker), once PDFium has loaded. */
  async function ask<T>(value: object, run = current(), transfer?: Transferable[]): Promise<T> {
    await run.ready;
    if (running !== run) throw new Error("PDFium worker stopped");
    return post<T>(run, value, transfer);
  }

  /** The worker holding open document `id`, after checking it has `page`. */
  const holder = (id: PdfDocumentId, page: number): Running => {
    const run = running;
    const sizes = run?.documents.get(id);
    if (!run || !sizes) throw new Error(`PDF document ${String(id)} is not open`);
    if (!Number.isInteger(page) || page < 0 || page >= sizes.length)
      throw new Error(`PDF document ${String(id)} has no page ${String(page)}`);
    return run;
  };

  const engine: PdfEngine = {
    apart: () => createPdfiumEngine(options),
    async open(bytes: Uint8Array, options: PdfOpenOptions): Promise<PdfDocument> {
      const run = current();
      let password: string | null = null;
      let retry = false;
      const began = performance.now();
      for (;;) {
        // The worker keeps its own copy until the document closes. (A copy
        // into a new buffer: a Node Buffer's slice is a view of its pool.)
        const copy = new Uint8Array(bytes);
        const reply = await ask<PdfiumOpenReply>({ type: "open", bytes: copy, password }, run, [
          copy.buffer,
        ]);
        if (reply.status === "invalid")
          throw new PdfOpenError("invalid", "PDFium cannot read this PDF");
        if (reply.status === "password") {
          password = await options.password(retry);
          if (password === null) throw new PdfOpenError("password", "");
          retry = true;
          continue;
        }
        const id = reply.document as PdfDocumentId;
        const pageSizes = reply.pageSizes;
        debug(
          `open ${String(bytes.length)} bytes, ${String(pageSizes.length)} pages in ${(performance.now() - began).toFixed(1)}ms`,
        );
        run.documents.set(id, pageSizes);
        let outline: Promise<readonly PdfOutlineEntry[]> | null = null;
        return {
          id,
          pageSizes,
          outline: () => {
            if (!run.documents.has(id)) return Promise.reject(new Error("PDF document is closed"));
            return (outline ??= ask<readonly PdfOutlineEntry[]>(
              { type: "outline", document: id },
              run,
            ));
          },
          pageText(page) {
            return ask<string>({ type: "pageText", document: id, page }, holder(id, page));
          },
          close() {
            if (!run.documents.delete(id) || running !== run) return;
            void post<boolean>(run, { type: "close", document: id }).catch(() => {});
          },
        };
      }
    },
    async rasterize(document: PdfDocumentId, page: number, scale: number): Promise<CanvasPixels> {
      const run = holder(document, page);
      const began = performance.now();
      const result = await ask<PdfiumRaster>({ type: "rasterize", document, page, scale }, run);
      debug(
        `rasterize page ${String(page)} @${String(scale)}x ${String(result.width)}x${String(result.height)}` +
          ` draw=${result.ms.toFixed(1)}ms total=${(performance.now() - began).toFixed(1)}ms`,
      );
      return {
        width: result.width,
        height: result.height,
        data: new Uint8ClampedArray(result.data),
      };
    },
    async textRuns(document: PdfDocumentId, page: number): Promise<readonly PdfTextRun[]> {
      return ask<readonly PdfTextRun[]>(
        { type: "textRuns", document, page },
        holder(document, page),
      );
    },
  };
  return {
    engine,
    async ready() {
      await current().ready;
    },
    dispose() {
      if (!disposing) {
        disposed = true;
        const run = running;
        if (!run) disposing = Promise.resolve();
        else {
          lose(run, new Error("PDFium engine is disposed"));
          disposing = run.owned.dispose();
        }
      }
      return disposing;
    },
  };
}
