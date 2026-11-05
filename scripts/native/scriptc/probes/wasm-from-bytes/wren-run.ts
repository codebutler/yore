// Runs one Wren program through the vendored Emscripten glue, handing the
// glue an `instantiateWasm` hook so it never reaches `instantiateStreaming`
// or the global `WebAssembly`. Under Bun the hook uses the engine's own
// WebAssembly (bun.ts); natively it uses wasm-api.ts over Wasmtime (main.ts),
// per the plan's D5.
import createWrenModule from "../../../../../vendor/wren/wren.mjs";

/** Instantiates wasm bytes against the glue's import object. */
export type Instantiate = (bytes: Uint8Array, imports: object) => Promise<object>;

type Glue = {
  ccall: (
    name: string,
    returnType: string | null,
    argTypes: string[],
    args: unknown[],
    opts?: { async?: boolean },
  ) => unknown;
  _malloc: (bytes: number) => number;
  _free: (ptr: number) => void;
  lengthBytesUTF8: (text: string) => number;
  stringToUTF8: (text: string, ptr: number, maxBytes: number) => void;
};

type GlueOptions = {
  instantiateWasm: (imports: object, receive: (instance: object) => void) => object;
};

export async function runWren(bytes: Uint8Array, instantiate: Instantiate, source: string) {
  let output = "";
  const errors: string[] = [];
  (globalThis as { __wrenHosts?: unknown }).__wrenHosts = {
    write(_id: number, text: string) {
      output += text;
    },
    loadModule(_id: number, _name: string) {
      return null;
    },
    resolveModule(_id: number, _importer: string, _name: string) {
      return null;
    },
    error(_id: number, type: number, module: string, line: number, message: string) {
      errors.push(`error ${type} ${module}:${line} ${message}`);
    },
  };
  const options: GlueOptions = {
    instantiateWasm(imports, receive) {
      void instantiate(bytes, imports).then(receive);
      return {};
    },
  };
  const started = performance.now();
  const glue = (await (createWrenModule as (options: GlueOptions) => Promise<unknown>)(
    options,
  )) as Glue;
  const loadMs = performance.now() - started;
  const id = glue.ccall("wren_vm_new", "number", ["number"], [0]) as number;
  const size = glue.lengthBytesUTF8(source) + 1;
  const ptr = glue._malloc(size);
  glue.stringToUTF8(source, ptr, size);
  const ran = performance.now();
  const result = (await glue.ccall("wren_vm_interpret", "number", ["number", "number"], [id, ptr], {
    async: true,
  })) as number;
  const runMs = performance.now() - ran;
  glue._free(ptr);
  glue.ccall("wren_vm_free", null, ["number"], [id]);
  return { output, errors, result, loadMs, runMs };
}

/** The program, and the lines either run must print. */
export const SOURCE = [
  'System.print("hello from wren")',
  "var sum = 0",
  "for (i in 1..100000) sum = sum + i % 7",
  'System.print("sum %(sum)")',
  "System.print([3, 1, 2].sort().toString)",
].join("\n");

export function report(run: Awaited<ReturnType<typeof runWren>>) {
  for (const line of run.output.trimEnd().split("\n")) console.log(`wren: ${line}`);
  for (const line of run.errors) console.log(line);
  console.log(`result: ${run.result}`);
  console.log(`time load-ms ${run.loadMs.toFixed(1)}`);
  console.log(`time run-ms ${run.runMs.toFixed(1)}`);
}
