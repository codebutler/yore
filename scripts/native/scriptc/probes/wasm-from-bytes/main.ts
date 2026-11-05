// The scriptc side of wasm-from-bytes: wasm-api.ts over Wasmtime (D5). The
// bytes are read from disk here; in the desktop they come from the asset pack.
import { readFileSync } from "node:fs";
import { Instance, Module, type ImportObject } from "../wasmtime/wasm-api.ts";
import { report, runWren, SOURCE } from "./wren-run.ts";

const bytes = readFileSync(new URL("../../../../../vendor/wren/wren.wasm", import.meta.url));
report(
  await runWren(
    bytes,
    async (wasm, imports) => new Instance(new Module(wasm), imports as ImportObject),
    SOURCE,
  ),
);
