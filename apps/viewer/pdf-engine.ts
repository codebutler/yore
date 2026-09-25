// pdf.js integration boundary. Owns the one-time worker + asset wiring
// and the getDocument call; everything above it (index.js) deals only in
// the returned PDFDocumentProxy and the re-exported render helpers, never
// in vendored module paths. Browser-only (instantiates a Worker), so this
// is not bun-testable — pure logic lives in viewer-util.js.

import {
  getDocument,
  GlobalWorkerOptions,
  TextLayer,
  setLayerDimensions,
  RenderingCancelledException,
} from "../../../vendor/pdfjs/pdfjs.mjs";

// The TC39 "upsert" proposal method isn't in our configured lib target yet —
// declare it ambiently so the shim below (and any future caller) type-checks
// without bumping the project's `lib` setting.
declare global {
  interface Map<K, V> {
    getOrInsertComputed(key: K, callback: (key: K) => V): V;
  }
}

// pdf.js 5.x calls Map.prototype.getOrInsertComputed (the TC39 "upsert"
// proposal) on its render-intent cache, with no bundled fallback. That
// method only shipped in very recent browser engines, so guard it with a
// spec-minimal shim — otherwise rendering throws on slightly older
// browsers even though parsing (in the worker) succeeds. Installed at
// module-eval time, well before the first loadDocument() call.
if (typeof Map.prototype.getOrInsertComputed !== "function") {
  Object.defineProperty(Map.prototype, "getOrInsertComputed", {
    value(key: unknown, callback: (key: unknown) => unknown) {
      if (this.has(key)) return this.get(key);
      const value = callback(key);
      this.set(key, value);
      return value;
    },
    writable: true,
    configurable: true,
  });
}

// The worker + lazily-fetched decoders/fonts/ICC profiles sit alongside
// the bundle (copied verbatim by vendor/build.sh). Resolve them off this
// module's URL so it works regardless of where the SPA is served from.
const VENDOR = new URL("../../../vendor/pdfjs/", import.meta.url);

GlobalWorkerOptions.workerSrc = new URL("pdf.worker.mjs", VENDOR).href;

const ASSET_URLS = {
  wasmUrl: new URL("wasm/", VENDOR).href,
  iccUrl: new URL("iccs/", VENDOR).href,
  standardFontDataUrl: new URL("standard_fonts/", VENDOR).href,
};

// Load a PDF from raw bytes. `onPassword` (updatePassword, reason) is
// pdf.js's protected-document hook — reason 1 = needs password, 2 =
// previous attempt was wrong. Returns the loading task: `.promise`
// resolves to the PDFDocumentProxy, and `.destroy()` aborts the load.
/**
 * @param {Uint8Array} data
 * @param {{ onPassword?: (update: (pw: string) => void, reason: number) => void }} [opts]
 */
export function loadDocument(
  data: Uint8Array,
  { onPassword }: { onPassword?: (update: (pw: string) => void, reason: number) => void } = {},
) {
  const task = getDocument({ data, ...ASSET_URLS });
  if (onPassword) task.onPassword = onPassword;
  return task;
}

export { TextLayer, setLayerDimensions, RenderingCancelledException };
