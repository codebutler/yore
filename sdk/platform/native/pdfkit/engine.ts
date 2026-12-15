// The native hosts' PDF engine: macOS PDFKit (yore-native's pdfkit.rs, in the
// native library) behind a Bun worker, so parsing, text extraction and page
// drawing never block the event pump. The worker starts with the first
// request, which loads the library; a worker that dies fails what it was
// doing, and the next request starts another (the documents the dead one
// held are gone, and say so).
//
// The worker comes from the host's workerHost(), which owns it and waits for
// its thread at teardown: the full-screen desktop (scripts/native/desktop.ts)
// binds one, and so does a packaged Bun app that reaches the PDF seam (its
// workers binding), whose build compiles worker.ts into the executable
// (module-workers.ts reads the start below). Since the worker starts with the
// first request, the host need only be bound by then.
//
// With `debug` (the hosts turn it on with `YORE_PDFKIT_DEBUG=1`) it logs as
// `[pdfkit]` how long the worker took to start (and load the library), and
// each page drawn: its size, the time PDFKit took to draw it in the worker,
// and the round trip around that.

import { PdfOpenError } from "../../pdf.ts";
import type {
  PdfDocument,
  PdfDocumentId,
  PdfEngine,
  PdfOpenOptions,
  PdfOutlineEntry,
  PdfPageSize,
  PdfTextRun,
} from "../../pdf.ts";
import type { CanvasPixels } from "../../renderer/canvas-values-contract.ts";
import { workerHost, type OwnedWorker } from "../../worker-host.ts";

type OpenReply =
  | {
      readonly status: "open";
      readonly document: number;
      readonly pageSizes: readonly PdfPageSize[];
    }
  | { readonly status: "password" }
  | { readonly status: "invalid" };

interface Running {
  /** The host's worker: its signal aborts when the thread stops (or the
   *  host is released), and `dispose()` settles once it has exited. */
  readonly owned: OwnedWorker;
  /** The library loaded (or why it did not). */
  readonly ready: Promise<boolean>;
  /** Requests waiting for this worker's answer. */
  readonly pending: Map<number, { resolve(value: unknown): void; reject(error: Error): void }>;
  /** The documents this worker holds, with their page sizes. */
  readonly documents: Map<PdfDocumentId, readonly PdfPageSize[]>;
}

/** A PDFKit engine over `library` (a native library built with yore-native's
 *  `pdfkit` feature), whose parsing and drawing run in a worker. `debug`
 *  logs the worker's start and each page drawn as `[pdfkit]`. */
export function createPdfKitEngine(
  library: string,
  options: { readonly debug?: boolean } = {},
): {
  readonly engine: PdfEngine;
  dispose(): Promise<void>;
} {
  const debug = (...values: unknown[]) => {
    if (options.debug) console.log("[pdfkit]", ...values);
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

  function post<T>(run: Pick<Running, "owned" | "pending">, value: object): Promise<T> {
    const id = ++nextRequest;
    return new Promise<T>((resolve, reject) => {
      run.pending.set(id, {
        resolve: (result) => {
          resolve(result as T);
        },
        reject,
      });
      run.owned.worker.postMessage({ id, ...value });
    });
  }

  const start = (): Running => {
    const owned = workerHost().createModuleWorker(new URL("./worker.ts", import.meta.url));
    const { worker } = owned;
    const pending: Running["pending"] = new Map();
    const began = performance.now();
    const ready = post<boolean>({ owned, pending }, { type: "init", library });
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
        lose(run, new Error(disposed ? "PDFKit engine is disposed" : "PDFKit worker stopped"));
      },
      { once: true },
    );
    worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const reply = event.data;
      const request = pending.get(reply.id);
      if (!request) return;
      pending.delete(reply.id);
      if (reply.error) request.reject(new Error(reply.error));
      else request.resolve(reply.result);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      lose(run, new Error(`PDFKit worker failed: ${event.message || "unknown error"}`));
      void owned.dispose();
    };
    return run;
  };

  /** The running worker, started now if there is none. */
  const current = (): Running => {
    if (disposed) throw new Error("PDFKit engine is disposed");
    running ??= start();
    return running;
  };

  /** Asks the worker holding `document` (or, with none, the current one). */
  async function ask<T>(value: object, run = current()): Promise<T> {
    await run.ready;
    if (running !== run) throw new Error("PDFKit worker stopped");
    return post<T>(run, value);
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
    async open(bytes: Uint8Array, options: PdfOpenOptions): Promise<PdfDocument> {
      if (
        bytes.length < 5 ||
        bytes[0] !== 37 ||
        bytes[1] !== 80 ||
        bytes[2] !== 68 ||
        bytes[3] !== 70 ||
        bytes[4] !== 45
      )
        throw new PdfOpenError("invalid", "PDF data has no PDF header");
      const run = current();
      let password: string | null = null;
      let retry = false;
      for (;;) {
        const reply = await ask<OpenReply>({ type: "open", bytes: bytes.slice(), password }, run);
        if (reply.status === "invalid")
          throw new PdfOpenError("invalid", "PDFKit cannot read this PDF");
        if (reply.status === "password") {
          password = await options.password(retry);
          if (password === null) throw new PdfOpenError("password", "");
          retry = true;
          continue;
        }
        const id = reply.document as PdfDocumentId;
        const pageSizes = reply.pageSizes;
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
      const result = await ask<{ width: number; height: number; data: ArrayBuffer; ms: number }>(
        { type: "rasterize", document, page, scale },
        run,
      );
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
    dispose() {
      if (!disposing) {
        disposed = true;
        const run = running;
        if (!run) disposing = Promise.resolve();
        else {
          lose(run, new Error("PDFKit engine is disposed"));
          disposing = run.owned.dispose();
        }
      }
      return disposing;
    },
  };
}
