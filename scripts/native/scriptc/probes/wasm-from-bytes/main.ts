import { promiseFrom } from "../../../../../sdk/std/promise.ts";
// The scriptc side of wasm-from-bytes: wasm-api.ts over Wasmtime (D5), bound
// as the loader's wasm host. Its Module and Instance satisfy the seam's types
// as they are (an import record is passed through, an Instance is a
// WasmInstance). The bytes are read from disk here; in the desktop they come
// from the asset pack.
import { readFileSync } from "node:fs";
import type { WasmHost, WasmImports, WasmInstance } from "../../../../../sdk/platform/wasm.ts";
import { Instance, Module } from "../wasmtime/wasm-api.ts";
import { report, runWren, SOURCE } from "./wren-run.ts";

const wasmtimeHost: WasmHost = {
  instantiate(url: URL, imports: WasmImports): Promise<WasmInstance> {
    return promiseFrom(() => {
      const bytes = readFileSync(url);
      return new Instance(new Module(bytes), imports);
    });
  },
};

report(await runWren(wasmtimeHost, SOURCE));
