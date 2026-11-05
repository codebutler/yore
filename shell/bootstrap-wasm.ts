import { engineWasmHost } from "../sdk/platform/engine-wasm.ts";
import { bindWasmHost } from "../sdk/platform/wasm.ts";

// The page compiles wasm with the browser's own WebAssembly (streaming).
// Each worker binds its own at its entry.
export const releaseWasmHost = bindWasmHost(engineWasmHost);
