// Node: V8's WebAssembly, the bytes read from disk (Node's fetch has no file: URLs).
import { readFileSync } from "node:fs";
import type { WasmHost, WasmImports, WasmInstance } from "../../../../../sdk/platform/wasm.ts";
import { bench } from "./bench-core.ts";

const nodeHost: WasmHost = {
  async instantiate(url: URL, imports: WasmImports): Promise<WasmInstance> {
    const { instance } = await WebAssembly.instantiate(
      readFileSync(url),
      imports as WebAssembly.Imports,
    );
    return instance;
  },
};
console.log(
  JSON.stringify(await bench(nodeHost, undefined, Number(process.env.WREN_BENCH_CALLS ?? 20000))),
);
