// CanvasKit entry — Skia's wasm-built drawing API.
//
// The upstream canvaskit-wasm package ships its loader as a UMD/CJS
// blob (canvaskit.js) plus a separate canvaskit.wasm binary. We bundle
// the loader and ship the .wasm alongside; the wasm is fetched at
// runtime via the locateFile callback below.
//
// Apps consume this through the `canvaskit` bare specifier:
//
//   import CanvasKitInit from "canvaskit";
//   const ck = await CanvasKitInit();
//   const surface = ck.MakeWebGLCanvasSurface(canvasEl);

// The loader uses `module.exports = ...` (CommonJS) — bun build resolves
// this via its CJS interop and exposes the default export here.
import CanvasKitInit from "./raw/canvaskit-loader.js";

export default CanvasKitInit;
