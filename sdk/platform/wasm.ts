// How a realm compiles and instantiates a WebAssembly module: a host seam.
// The browser and Bun bind their engine's own WebAssembly (engine-wasm.ts);
// a scriptc executable binds Wasmtime through wasm-api.ts's Module and
// Instance. Nothing reaches for a global WebAssembly in its absence: a realm
// that bound nothing fails at the first instantiate, naming the seam.
//
// Each realm binds its own (the page at boot, each worker entry at its top,
// the native desktop, `bun test`'s preload): a worker shares no module state
// with the realm that spawned it.
//
// The types are the common shape of the browser's namespace and wasm-api.ts,
// so either is a host without a cast: an import is a function of wasm values,
// and an instance's exports are read as `unknown` and narrowed by the caller
// (a function with `typeof`, a memory by its `buffer`). They are also what
// scriptc can compile when the caller is typed TypeScript (WasmImport).

/** A function a module imports: any function of wasm values (numbers, and
 *  bigints for i64). `Function`, not a function type, because a record of
 *  typed functions of different arities (`(id: number) => void`, …) is what
 *  a typed caller passes, and scriptc compiles such a record only into
 *  `Function` slots; the browser's WebAssembly takes one as it is. */
// oxlint-disable-next-line typescript/no-unsafe-function-type -- see above
export type WasmImport = Function;

/** One import module's functions, by name, as their maker writes them. */
export type WasmImportModule = Readonly<Record<string, WasmImport>>;

/** The functions a module imports, by module and name, as a host receives
 *  them: each value is a WasmImport, read as `unknown` and narrowed with
 *  `typeof`. (scriptc cannot compile a host whose method takes a record of
 *  `Function`s, so the host's side of the record says `unknown`.) */
export type WasmImports = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** An instantiated module: its exports, narrowed by whoever reads them. */
export interface WasmInstance {
  readonly exports: Readonly<Record<string, unknown>>;
}

export interface WasmHost {
  /** Compiles the module at `url` (a packaged asset) and instantiates it
   *  against `imports`. A host that can stream does: the browser compiles
   *  while the bytes arrive. */
  instantiate(url: URL, imports: WasmImports): Promise<WasmInstance>;
}

let current: WasmHost | null = null;

/** Whether this realm has bound a wasm host (a test realm's preload has; a
 *  native desktop boot binds one only when it has not). */
export function hasWasmHost(): boolean {
  return current !== null;
}

/** The realm's wasm host; throws when the realm bound none. */
export function wasmHost(): WasmHost {
  if (!current) throw new Error("WebAssembly instantiation is not bound in this realm");
  return current;
}

export function bindWasmHost(host: WasmHost): () => void {
  if (current) throw new Error("WebAssembly instantiation is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

/** A memory export, read through its `buffer` (the browser's Memory and
 *  wasm-api.ts's both give a fresh ArrayBuffer once the memory has grown). */
export interface WasmMemory {
  readonly buffer: ArrayBuffer;
}

export function isWasmMemory(value: unknown): value is WasmMemory {
  return typeof value === "object" && value !== null && "buffer" in value;
}

/** An exported function, narrowed from `unknown` with `typeof`. Call it
 *  and read its result as `unknown` (`const r: unknown = f(1)`). */
// oxlint-disable-next-line typescript/no-unsafe-function-type -- see WasmImport
export type WasmExport = Function;

export function isWasmFunction(value: unknown): value is WasmExport {
  return typeof value === "function";
}
