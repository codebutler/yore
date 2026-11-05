import { loadDrawingKit } from "./canvaskit-surface.ts";

// A valid WASM module with the wrong ABI: compilation succeeds, but handing
// its exports to CanvasKit throws. The initializer must reject that handoff.
const kitModule = await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
try {
  await loadDrawingKit({ root: new URL("../../../", import.meta.url).href, kitModule });
  self.postMessage({ rejected: false });
} catch (error) {
  self.postMessage({
    rejected: true,
    message: error instanceof Error ? error.message : String(error),
  });
}
