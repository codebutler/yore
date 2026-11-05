// The Bun side of wasm-from-bytes: the engine's own WebAssembly.
import { readFileSync } from "node:fs";
import { report, runWren, SOURCE } from "./wren-run.ts";

const bytes = readFileSync(new URL("../../../../../vendor/wren/wren.wasm", import.meta.url));
report(
  await runWren(
    bytes,
    async (wasm, imports) =>
      (await WebAssembly.instantiate(wasm, imports as WebAssembly.Imports)).instance,
    SOURCE,
  ),
);
