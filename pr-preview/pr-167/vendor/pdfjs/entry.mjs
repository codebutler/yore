// Re-export surface for js/apps/viewer/*. Bundled into pdfjs.mjs by
// vendor/build.sh.
//
// pdf.js ships three runtime pieces beyond the main API:
//   - the worker (pdf.worker.mjs) — copied verbatim, wired at runtime
//     via GlobalWorkerOptions.workerSrc (it's already self-contained,
//     so it doesn't go through this bundle);
//   - WASM decoders (wasm/qcms_bg, openjpeg, jbig2) — color management +
//     JPEG2000/JBIG2 image decode, fetched lazily by the worker only
//     when a PDF needs them, via the getDocument `wasmUrl` option;
//   - standard fonts + ICC profiles (standard_fonts/, iccs/) — base-14
//     font substitution + ICC color, via `standardFontDataUrl`/`iccUrl`.
// All of those are copied alongside this bundle (see build.json "copy")
// and pointed at by URL from js/apps/viewer/pdf-engine.js.

export {
  getDocument,
  GlobalWorkerOptions,
  TextLayer,
  setLayerDimensions,
  RenderingCancelledException,
  PixelsPerInch,
  version,
} from 'pdfjs-dist';
