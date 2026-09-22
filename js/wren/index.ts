// Wren scripting runtime. Loads the Wren VM (compiled to WASM in vendor/wren/,
// built by vendor/wren/build.sh) and hands out persistent, isolated VMs.
//
// Each createVM() is an independent WrenVM: its modules, variables and heap
// are its own, so two VMs never see each other's state. Interpreting more
// source into the same VM reuses its "main" module, so a `var` from one
// interpret is visible to the next — that's how a caller runs a program in
// pieces that share scope.
//
// Host interaction is dynamic and lives entirely in JS. A VM is created with a
// `write` sink, an `onError` callback, and a `methods` table. A script reaches
// the host through the generic foreign primitives the shim binds:
// `__Host.call(name, arg)` (both strings, returns a string) and
// `__Host.callBin(name, bytes)` (raw byte buffers both ways — handlers live in
// a separate `binMethods` table and exchange Uint8Arrays); a caller layers any
// nice Wren API (Slide.*, Store.*, …) on top as plain Wren that calls them.
// Adding a host method is therefore pure JS — no C, no rebuild.
//
// Why interprets are serialised: the module is built with Emscripten ASYNCIFY
// so a host method can block the Wren fiber on a JS promise. ASYNCIFY keeps
// one suspended stack per module instance, so interprets run one at a time
// across ALL VMs via `tail`. (VM *state* is isolated regardless; only
// execution is serialised — moot on JS's single thread.)

import createWrenModule from "../../vendor/wren/wren.mjs";

// ./stdlib.ts is loaded on demand (below) rather than statically: it pulls in
// the VFS, the app registry, the window manager and the dialog layer, and a VM
// created without `stdlib: true` needs none of them. Keeping this module a
// leaf is what lets it load in a worker — and under `bun test`.

// The slice of the Emscripten factory output this module uses. The vendored
// glue ships untyped; `ccall` genuinely returns whatever the C signature
// says (number here, or a Promise under ASYNCIFY), hence unknown + casts at
// each call site.
type WrenModule = {
  ccall: (
    name: string,
    returnType: string | null,
    argTypes: string[],
    args: unknown[],
    opts?: { async?: boolean },
  ) => unknown;
  _malloc: (bytes: number) => number;
  _free: (ptr: number) => void;
  lengthBytesUTF8: (str: string) => number;
  stringToUTF8: (str: string, ptr: number, maxBytes: number) => void;
};

let modulePromise: Promise<WrenModule> | null = null;
function loadModule(): Promise<WrenModule> {
  if (!modulePromise) modulePromise = createWrenModule() as Promise<WrenModule>;
  return modulePromise;
}

// id → { write, methods, binMethods, onError }, keyed by the integer the C
// side stores in each VM's userData and passes back on every write / error /
// call / callBin.
const hosts = new Map<
  number,
  {
    write: (text: string) => void;
    methods: Record<string, (arg: string) => unknown>;
    binMethods: Record<string, (arg: Uint8Array) => unknown>;
    onError?: ((type: number, module: string, line: number, message: string) => void) | undefined;
  }
>();
const noop = () => {};

// The C shim reaches back into JS through this well-known global.
(globalThis as { __wrenHosts?: unknown }).__wrenHosts = {
  write(id: number, text: string) {
    const h = hosts.get(id);
    if (h) h.write(text);
  },
  error(id: number, type: number, module: string, line: number, message: string) {
    const h = hosts.get(id);
    if (h && h.onError) h.onError(type, module, line, message);
  },
  async call(id: number, name: string, arg: string) {
    const h = hosts.get(id);
    const fn = h && h.methods[name];
    if (!fn) return "";
    const r = await fn(arg);
    return r == null ? "" : String(r);
  },
  // Binary twin of call. The handler receives a Uint8Array (the raw bytes of
  // the Wren String arg) and may return a Uint8Array, an ArrayBuffer, or a
  // string (UTF-8 encoded on the way back). The C shim copies the returned
  // bytes into a fresh Wren String — no base64, no transcode.
  async callBin(id: number, name: string, argBytes: Uint8Array) {
    const h = hosts.get(id);
    const fn = h && h.binMethods[name];
    if (!fn) return new Uint8Array(0);
    const r = await fn(argBytes);
    if (r == null) return new Uint8Array(0);
    if (r instanceof Uint8Array) return r;
    if (r instanceof ArrayBuffer) return new Uint8Array(r);
    return new TextEncoder().encode(String(r));
  },
};

// The generic foreign primitive every host call funnels through, defined once
// per VM as the first interpret. Callers' Wren APIs are sugar over it. (Not
// `__Host` — a leading `__` makes Wren parse the name as a static field.)
// Used only when `stdlib: false`; the stdlib bundle defines its own richer
// Host class (with callJSON) on top of the same foreign declaration.
const HOST_CLASS =
  "class Host {\n  foreign static call(name, arg)\n  foreign static callBin(name, arg)\n}\n";

let tail = Promise.resolve();
/**
 * @param {() => Promise<number>} job
 * @returns {Promise<number>}
 */
function enqueue(job: () => Promise<number>): Promise<number> {
  const p = tail.then(job, job);
  tail = p.then(noop, noop); // keep the chain alive past a failed run
  return p;
}

async function interpret(Module: WrenModule, id: number, source: string) {
  const ptr = allocUtf8(Module, String(source ?? ""));
  try {
    return (await Module.ccall("wren_vm_interpret", "number", ["number", "number"], [id, ptr], {
      async: true,
    })) as number;
  } finally {
    Module._free(ptr);
  }
}

/**
 * Create an isolated, persistent Wren VM.
 *
 * With `stdlib: true`, the VM boots with the pc Wren stdlib already
 * interpreted into its main module: Host.callJSON, JSON, Ensure,
 * Runtime, VFS, Dialog, Clipboard, Time. Caller's `methods` are merged
 * over `stdlibMethods()` so a caller can override a stdlib host method
 * by registering the same name. Default off — existing callers that
 * register only raw Host.call methods (slide/buzz/surf/spin) are
 * unaffected and don't pay the stdlib parse cost.
 *
 * interpret resolves to the Wren result (0 ok / 1 compile / 2 runtime).
 */
export async function createVM(
  opts: {
    write?: (text: string) => void;
    methods?: Record<string, (arg: string) => unknown>;
    binMethods?: Record<string, (arg: Uint8Array) => unknown>;
    onError?: (type: number, module: string, line: number, message: string) => void;
    stdlib?: boolean;
  } = {},
): Promise<{
  id: number;
  interpret: (source: string) => Promise<number>;
  dispose: () => void;
}> {
  const Module = await loadModule();
  // Import before taking a VM-table slot. A rejected stdlib load must not
  // leak a wren_vm_new entry; the table is fixed-size.
  const stdlib = opts.stdlib ? await import("./stdlib.ts") : null;
  const id = Module.ccall("wren_vm_new", "number", [], []) as number;
  if (id < 0) throw new Error("wren: VM table full");
  try {
    // vmRef gives stdlib methods (Bus, future) a handle they can fill in
    // after createVM completes — at the time stdlibMethods() runs, the
    // VM's interpret/dispose closures don't exist yet. `disposers` is the
    // teardown hook list run before wren_vm_free; stdlib registers per-VM
    // cleanup (bus unsubs, etc.) into it.
    const vmRef: {
      id: number;
      vm: { interpret: (source: string) => Promise<number> } | null;
      disposers: Array<() => void>;
    } = { id, vm: null, disposers: [] };
    const methods = stdlib
      ? { ...stdlib.stdlibMethods({ vmRef }), ...opts.methods }
      : opts.methods || {};
    const binMethods = stdlib
      ? { ...stdlib.stdlibBinMethods(), ...opts.binMethods }
      : opts.binMethods || {};
    hosts.set(id, {
      write: opts.write || noop,
      methods,
      binMethods,
      onError: opts.onError,
    });
    const bootstrap = stdlib ? await stdlib.loadStdlibSource() : HOST_CLASS;
    await enqueue(() => interpret(Module, id, bootstrap));
    const vm = {
      id,
      interpret: (source: string) => enqueue(() => interpret(Module, id, source)),
      dispose() {
        for (const fn of vmRef.disposers) {
          try {
            fn();
          } catch (e) {
            console.warn("[wren] disposer threw:", e);
          }
        }
        vmRef.disposers.length = 0;
        Module.ccall("wren_vm_free", null, ["number"], [id]);
        hosts.delete(id);
      },
    };
    vmRef.vm = vm;
    return vm;
  } catch (error) {
    Module.ccall("wren_vm_free", null, ["number"], [id]);
    hosts.delete(id);
    throw error;
  }
}

function allocUtf8(Module: WrenModule, str: string) {
  const bytes = Module.lengthBytesUTF8(str) + 1;
  const ptr = Module._malloc(bytes);
  Module.stringToUTF8(str, ptr, bytes);
  return ptr;
}
