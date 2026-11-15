// The wasm host of a realm whose JavaScript engine has WebAssembly: the
// browser (page and workers) and Bun. A scriptc executable has no engine
// WebAssembly and binds Wasmtime instead (wasm.ts).
import type { WasmHost, WasmImports, WasmInstance } from "./wasm.ts";

/** The import record as the engine's own type: every value must be a function. */
function engineImports(imports: WasmImports): WebAssembly.Imports {
  const result: Record<string, WebAssembly.ModuleImports> = {};
  for (const [module, functions] of Object.entries(imports)) {
    const record: WebAssembly.ModuleImports = {};
    for (const [name, value] of Object.entries(functions)) {
      if (typeof value !== "function")
        throw new TypeError(`import ${module}.${name} is not a function`);
      record[name] = value;
    }
    result[module] = record;
  }
  return result;
}

async function fetchBytes(url: URL): Promise<ArrayBuffer> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`${String(response.status)} : ${response.url || url.href}`);
  return response.arrayBuffer();
}

export const engineWasmHost: WasmHost = {
  async instantiate(url: URL, given: WasmImports): Promise<WasmInstance> {
    const host: { WebAssembly?: typeof WebAssembly } = globalThis;
    const engine = host.WebAssembly;
    const imports = engineImports(given);
    if (engine === undefined) throw new Error("This realm's JavaScript engine has no WebAssembly");
    // A browser compiles while the bytes arrive. Bun reads a file: URL whole.
    if (url.protocol !== "file:" && typeof engine.instantiateStreaming === "function") {
      try {
        const streamed = await engine.instantiateStreaming(
          fetch(url, { credentials: "same-origin" }),
          imports,
        );
        return streamed.instance;
      } catch (error) {
        // A server that sends the wrong MIME type cannot stream; the bytes
        // still compile (the Emscripten loader this replaced did the same).
        console.error(`wasm streaming compile failed: ${String(error)}`);
        console.error("falling back to ArrayBuffer instantiation");
      }
    }
    const { instance } = await engine.instantiate(await fetchBytes(url), imports);
    return instance;
  },
};
