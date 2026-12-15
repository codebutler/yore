import { requiredValue as checkedInvariant } from "../../required-value.ts";
// PDFKit lives behind a Bun worker so parsing, text extraction and raster
// drawing never block the event pump (engine.ts starts it).
// @ts-expect-error -- Bun FFI exists only in the native runtime.
import * as runtimeFFI from "bun:ffi";

interface Symbols {
  yp_open(
    bytes: Uint8Array,
    bytesLength: Uint8Array,
    password: Uint8Array,
    passwordLength: Uint8Array,
    hasPassword: number,
    status: Int32Array,
  ): number;
  yp_page_count(document: number): number;
  yp_page_size(document: number, page: number, size: Float64Array): number;
  yp_page_text(document: number, page: number, out: Uint8Array, length: Uint8Array): number;
  yp_outline(document: number, out: Uint8Array, length: Uint8Array): number;
  yp_text_runs(document: number, page: number, out: Uint8Array, length: Uint8Array): number;
  yp_raster(
    document: number,
    page: number,
    scale: number,
    out: Uint8Array,
    length: Uint8Array,
    size: Uint32Array,
  ): number;
  yp_close(document: number): number;
}

type Request =
  | { id: number; type: "init"; library: string }
  | { id: number; type: "open"; bytes: Uint8Array; password: string | null }
  | { id: number; type: "outline"; document: number }
  | { id: number; type: "close"; document: number }
  | { id: number; type: "pageText"; document: number; page: number }
  | { id: number; type: "textRuns"; document: number; page: number }
  | { id: number; type: "rasterize"; document: number; page: number; scale: number };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<Request>) => void) | null;
  postMessage(value: unknown, transfer?: Transferable[]): void;
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const empty = new Uint8Array(0);
let handle: { symbols: Symbols; close(): void } | null = null;

function symbols(): Symbols {
  if (!handle) throw new Error("PDFKit worker is not initialized");
  return handle.symbols;
}

function bytesOf(copy: (out: Uint8Array) => number): Uint8Array {
  const length = copy(empty);
  if (length < 0 || length > 64 * 1024 * 1024) throw new Error("PDFKit value is unavailable");
  const out = new Uint8Array(length);
  if (copy(out) !== length) throw new Error("PDFKit value changed during copy");
  return out;
}

function pageSize(document: number, page: number): { width: number; height: number } {
  const size = new Float64Array(2);
  if (!symbols().yp_page_size(document, page, size))
    throw new Error(`PDF page ${String(page)} is unavailable`);
  return {
    width: checkedInvariant(size[0], "required size[0]"),
    height: checkedInvariant(size[1], "required size[1]"),
  };
}

scope.onmessage = (event) => {
  const request = event.data;
  try {
    if (request.type === "init") {
      if (handle) throw new Error("PDFKit worker already initialized");
      handle = runtimeFFI.dlopen(request.library, {
        yp_open: {
          args: ["buffer", "buffer_length", "buffer", "buffer_length", "i32", "buffer"],
          returns: "u32",
        },
        yp_page_count: { args: ["u32"], returns: "i32" },
        yp_page_size: { args: ["u32", "i32", "buffer"], returns: "i32" },
        yp_page_text: { args: ["u32", "i32", "buffer", "buffer_length"], returns: "i32" },
        yp_outline: { args: ["u32", "buffer", "buffer_length"], returns: "i32" },
        yp_text_runs: { args: ["u32", "i32", "buffer", "buffer_length"], returns: "i32" },
        yp_raster: {
          args: ["u32", "i32", "f64", "buffer", "buffer_length", "buffer"],
          returns: "i32",
        },
        yp_close: { args: ["u32"], returns: "i32" },
      }) as { symbols: Symbols; close(): void };
      scope.postMessage({ id: request.id, result: true });
      return;
    }
    const s = symbols();
    if (request.type === "open") {
      if (
        request.bytes.length < 5 ||
        request.bytes[0] !== 37 ||
        request.bytes[1] !== 80 ||
        request.bytes[2] !== 68 ||
        request.bytes[3] !== 70 ||
        request.bytes[4] !== 45
      ) {
        scope.postMessage({ id: request.id, result: { status: "invalid" } });
        return;
      }
      const status = new Int32Array(1);
      const password = request.password === null ? empty : encoder.encode(request.password);
      const document = s.yp_open(
        request.bytes,
        request.bytes,
        password,
        password,
        request.password === null ? 0 : 1,
        status,
      );
      if (!document) {
        scope.postMessage({
          id: request.id,
          result: { status: status[0] === 1 ? "password" : "invalid" },
        });
        return;
      }
      const count = s.yp_page_count(document);
      const pageSizes = Array.from({ length: count }, (_, page) => pageSize(document, page));
      scope.postMessage({ id: request.id, result: { status: "open", document, pageSizes } });
      return;
    }
    if (request.type === "close") {
      s.yp_close(request.document);
      scope.postMessage({ id: request.id, result: true });
      return;
    }
    if (request.type === "pageText") {
      const bytes = bytesOf((out) => s.yp_page_text(request.document, request.page, out, out));
      scope.postMessage({ id: request.id, result: decoder.decode(bytes) });
      return;
    }
    if (request.type === "outline" || request.type === "textRuns") {
      const bytes = bytesOf((out) =>
        request.type === "outline"
          ? s.yp_outline(request.document, out, out)
          : s.yp_text_runs(request.document, request.page, out, out),
      );
      const result: unknown = JSON.parse(decoder.decode(bytes));
      scope.postMessage({ id: request.id, result });
      return;
    }
    const size = pageSize(request.document, request.page);
    const requested = request.scale;
    if (!Number.isFinite(requested) || requested <= 0) throw new Error("Invalid PDF raster scale");
    const pixels = size.width * size.height * requested * requested;
    const fitted = pixels > 16_000_000 ? requested * Math.sqrt(16_000_000 / pixels) : requested;
    const dimensions = new Uint32Array(2);
    const began = performance.now();
    const length = s.yp_raster(request.document, request.page, fitted, empty, empty, dimensions);
    if (length < 0) throw new Error("PDFKit could not rasterize this page");
    const data = new Uint8Array(length);
    if (s.yp_raster(request.document, request.page, fitted, data, data, dimensions) !== length)
      throw new Error("PDFKit raster changed during draw");
    scope.postMessage(
      {
        id: request.id,
        result: {
          width: dimensions[0],
          height: dimensions[1],
          data: data.buffer,
          // How long PDFKit took to draw it (the engine's `[pdfkit]` log).
          ms: performance.now() - began,
        },
      },
      [data.buffer],
    );
  } catch (error) {
    scope.postMessage({
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
