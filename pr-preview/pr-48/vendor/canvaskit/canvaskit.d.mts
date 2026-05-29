// Type-side companion for canvaskit.mjs. The bundled .mjs ships
// // @ts-nocheck. We declare the surface as `any` here — typing
// CanvasKit's full API is a multi-thousand-line ambient declaration
// already shipped by canvaskit-wasm; we don't need it for our pure
// helpers (skia.test.js covers what's testable without wasm).

declare const CanvasKitInit: any;
export default CanvasKitInit;
