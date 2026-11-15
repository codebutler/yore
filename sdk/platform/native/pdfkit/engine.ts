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
import { workerHost } from "../../worker-host.ts";

type OpenReply =
  | {
      readonly status: "open";
      readonly document: number;
      readonly pageSizes: readonly PdfPageSize[];
    }
  | { readonly status: "password" }
  | { readonly status: "invalid" };

/** A PDFKit engine whose parsing and drawing run in a native worker. */
export function createPdfKitEngine(library: string): {
  readonly engine: PdfEngine;
  dispose(): Promise<void>;
} {
  const owned = workerHost().createModuleWorker(new URL("./worker.ts", import.meta.url));
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const documents = new Map<PdfDocumentId, readonly PdfPageSize[]>();
  let nextRequest = 0;
  let closed = false;
  let disposing: Promise<void> | null = null;
  const fail = (error: Error) => {
    closed = true;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    documents.clear();
  };
  owned.worker.onmessage = (
    event: MessageEvent<{ id: number; result?: unknown; error?: string }>,
  ) => {
    const reply = event.data;
    const request = pending.get(reply.id);
    if (!request) return;
    pending.delete(reply.id);
    if (reply.error) request.reject(new Error(reply.error));
    else request.resolve(reply.result);
  };
  owned.worker.onerror = (event) => {
    event.preventDefault();
    fail(new Error(`PDFKit worker failed: ${event.message || "unknown error"}`));
  };
  owned.signal.addEventListener(
    "abort",
    () => {
      fail(new Error("PDFKit worker stopped"));
    },
    {
      once: true,
    },
  );
  function ask<T>(value: Record<string, unknown>): Promise<T> {
    if (closed) return Promise.reject(new Error("PDFKit engine is disposed"));
    const id = ++nextRequest;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, {
        resolve: (result) => {
          resolve(result as T);
        },
        reject,
      });
      owned.worker.postMessage({ id, ...value });
    });
  }
  const ready = ask<boolean>({ type: "init", library });
  void ready.catch(() => {}); // opening a PDF reports an initialization failure to its caller
  const openPage = (id: PdfDocumentId, page: number): void => {
    const sizes = documents.get(id);
    if (!sizes) throw new Error(`PDF document ${String(id)} is not open`);
    if (!Number.isInteger(page) || page < 0 || page >= sizes.length)
      throw new Error(`PDF document ${String(id)} has no page ${String(page)}`);
  };
  const engine: PdfEngine = {
    async open(bytes: Uint8Array, options: PdfOpenOptions): Promise<PdfDocument> {
      await ready;
      if (
        bytes.length < 5 ||
        bytes[0] !== 37 ||
        bytes[1] !== 80 ||
        bytes[2] !== 68 ||
        bytes[3] !== 70 ||
        bytes[4] !== 45
      )
        throw new PdfOpenError("invalid", "PDF data has no PDF header");
      let password: string | null = null;
      let retry = false;
      for (;;) {
        const reply = await ask<OpenReply>({ type: "open", bytes: bytes.slice(), password });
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
        documents.set(id, pageSizes);
        let outline: Promise<readonly PdfOutlineEntry[]> | null = null;
        return {
          id,
          pageSizes,
          outline: () => {
            if (!documents.has(id)) return Promise.reject(new Error("PDF document is closed"));
            return (outline ??= ask<readonly PdfOutlineEntry[]>({ type: "outline", document: id }));
          },
          pageText(page) {
            openPage(id, page);
            return ask<string>({ type: "pageText", document: id, page });
          },
          close() {
            if (!documents.delete(id)) return;
            void ask<boolean>({ type: "close", document: id }).catch(() => {});
          },
        };
      }
    },
    async rasterize(document: PdfDocumentId, page: number, scale: number): Promise<CanvasPixels> {
      openPage(document, page);
      await ready;
      const result = await ask<{ width: number; height: number; data: ArrayBuffer }>({
        type: "rasterize",
        document,
        page,
        scale,
      });
      return {
        width: result.width,
        height: result.height,
        data: new Uint8ClampedArray(result.data),
      };
    },
    async textRuns(document: PdfDocumentId, page: number): Promise<readonly PdfTextRun[]> {
      openPage(document, page);
      await ready;
      return ask<readonly PdfTextRun[]>({ type: "textRuns", document, page });
    },
  };
  return {
    engine,
    async dispose() {
      if (!disposing) {
        if (!closed) fail(new Error("PDFKit engine is disposed"));
        disposing = owned.dispose();
      }
      await disposing;
    },
  };
}
