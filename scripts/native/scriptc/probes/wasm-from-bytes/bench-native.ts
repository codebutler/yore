import { promiseFrom } from "../../../../../sdk/std/promise.ts";
// scriptc: Wasmtime through wasm-api.ts. `calls` runs only the host-call
// loop (WREN_BENCH_CALLS sets its length), for profiling that path.
import { readFileSync } from "node:fs";
import type { WasmHost, WasmImports, WasmInstance } from "../../../../../sdk/platform/wasm.ts";
import { Instance, Module } from "../wasmtime/wasm-api.ts";
import { bench } from "./bench-core.ts";

const wasmtimeHost: WasmHost = {
  instantiate(url: URL, imports: WasmImports): Promise<WasmInstance> {
    return promiseFrom(() => {
      return new Instance(new Module(readFileSync(url)), imports);
    });
  },
};
console.log(
  JSON.stringify(
    await bench(
      wasmtimeHost,
      process.argv[2] === "calls" ? "calls" : undefined,
      Number(process.env.WREN_BENCH_CALLS ?? 20000),
    ),
  ),
);
