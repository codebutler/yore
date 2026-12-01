// Bun or Node: the engine's own WebAssembly.
import { engineWasmHost } from "../../../../../sdk/platform/engine-wasm.ts";
import { bench } from "./bench-core.ts";

console.log(
  JSON.stringify(
    await bench(engineWasmHost, undefined, Number(process.env.WREN_BENCH_CALLS ?? 20000)),
  ),
);
