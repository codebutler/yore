// The Bun side of wasm-from-bytes: the engine's own WebAssembly, through the
// same seam the desktop binds (sdk/platform/engine-wasm.ts).
import { engineWasmHost } from "../../../../../sdk/platform/engine-wasm.ts";
import { report, runWren, SOURCE } from "./wren-run.ts";

report(await runWren(engineWasmHost, SOURCE));
