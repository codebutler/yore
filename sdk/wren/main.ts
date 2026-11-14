import { defined } from "./invariants.ts";
// In-thread engine. Also runs inside each worker, without stdlib/DOM imports.
import { checkRandomSeed } from "./random-seed.ts";
import { resolveModuleName } from "./module-names.ts";
import createWrenModule from "../../vendor/wren/wren.mjs";
import {
  createDebugEngine,
  type DebugEngine,
  type DebugExports,
  type DebugMessage,
} from "./debug-engine.ts";
import { ABORT } from "./debug-protocol.ts";
import { TAKE_ERROR } from "./host-source.ts";
import { LOCAL_LOAD } from "./local-loader.ts";
import { POST } from "./host-source.ts";
import {
  errorMessage,
  type InterpretOptions,
  type LocalValue,
  type VMHost,
  type WrenEngine,
  type WrenDebugVariable,
} from "./types.ts";
import { promiseFrom } from "../std/promise.ts";

// The slice of the Emscripten factory output this module uses. The vendored
// glue ships untyped; `ccall` genuinely returns whatever the C signature
// says (number here, or a Promise under ASYNCIFY), hence unknown + casts at
// each call site.
type WrenModule = DebugExports & {
  ccall: (
    name: string,
    returnType: string | null,
    argTypes: string[],
    args: unknown[],
    opts?: { async?: boolean },
  ) => unknown;
  _wren_watchdog_enable: (id: number) => void;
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

const hosts = new Map<number, Host>();
const noop = () => {};

type Host = VMHost & {
  /** Sources of the modules `import` may load, by name (not "main"). */
  modules: Readonly<Record<string, string>>;
  /** The program's own file: relative library imports resolve against it. */
  mainPath?: string;
  error: string;
  disposed: boolean;
  debug: DebugEngine | null;
  /** The control block's words, when the VM has a watchdog. */
  watchdog: Int32Array | null;
  /** The watchTag of the interpret running now (0 between interprets). */
  running: number;
};

/** Debugging needs a thread that may block: worker VMs only. */
export type EngineDebug = {
  control: SharedArrayBuffer;
  /** Commands in, sync host-call replies in (debug-protocol.ts). */
  mailbox: SharedArrayBuffer;
  /** Bootstrap line count (source-lines.ts). */
  offset: number;
  /** Stops, command replies and sync host calls, to the client. */
  send(this: void, message: DebugMessage): void;
  /** Stop on runtime errors nothing catches. */
  stopOnErrors?: boolean;
  /** Post trace lines (`{ type: "trace" }`) about arming, polls and stops. */
  trace?: boolean;
};

/** A watchdog also needs a thread that may be ended from outside: worker
 *  VMs only. The page sets ABORT; the VM's interrupt hook polls it. */
export type EngineWatchdog = { control: SharedArrayBuffer };

// Rejections MUST NOT escape EM_ASYNC_JS: handleSleep never resumes them.
// Return to Wren normally, then Host's wrapper consumes the local error and
// aborts the fiber. The C shim binds by signature, so RawHost_ needs no rebuild.
(globalThis as { __wrenHosts?: unknown }).__wrenHosts = {
  write(id: number, text: string) {
    const h = hosts.get(id);
    if (h && !h.disposed) h.write(text);
  },
  // An `import`'s module source (wren_host.c's loadModuleFn): synchronous,
  // registered with the VM before it ran anything. null: no such module.
  loadModule(id: number, name: string) {
    const h = hosts.get(id);
    return h && Object.hasOwn(h.modules, name) ? h.modules[name] : null;
  },
  // An import's canonical name (wren_host.c's resolveModuleFn): a Wrench
  // library's absolute path; null keeps the name as written.
  resolveModule(id: number, importer: string, name: string) {
    return resolveModuleName(importer, name, hosts.get(id)?.mainPath);
  },
  error(id: number, type: number, module: string, line: number, message: string) {
    const h = hosts.get(id);
    if (h && !h.disposed) h.onError(type, module, line, message);
  },
  async call(id: number, name: string, arg: string) {
    const h = defined(hosts.get(id), "hosts.get(id) must exist");
    if (name === TAKE_ERROR) {
      const error = h.error;
      h.error = "";
      return error;
    }
    // fn_local missed: load the module's bindings here, in this thread. The
    // answer is "" or why it failed (fn_local aborts with it), never Host's
    // pending error, which the next Host.call would read.
    if (name === LOCAL_LOAD) {
      try {
        if (isHostDisposed(h)) throw new Error("wren: VM disposed");
        if (!h.loadLocal) throw new Error(`wren: this VM cannot load ${arg}.`);
        await h.loadLocal(arg);
        return "";
      } catch (error) {
        return `${arg} could not be loaded: ${errorMessage(error)}`;
      }
    }
    try {
      if (isHostDisposed(h)) throw new Error("wren: VM disposed");
      const result = await h.call(name, arg);
      if (isHostDisposed(h)) throw new Error("wren: VM disposed");
      return result;
    } catch (error) {
      h.error = errorMessage(error);
      return "";
    }
  },
  // LocalHost_.local: synchronous, in this thread (wren_host.c's fn_local).
  callLocal(id: number, args: LocalValue[]) {
    const h = hosts.get(id);
    if (!h || h.disposed) throw new Error("wren: VM disposed");
    // Host.post: a one-way call to the page, in this thread, never parked.
    if (args[0] === POST) {
      h.post?.(
        String(args[1] ?? ""),
        String(args[2] ?? ""),
        typeof args[3] === "string" ? args[3] : "",
      );
      return null;
    }
    if (!h.local) throw new Error("wren: this VM answers no local calls");
    return h.local(args);
  },
  // Which of a local member's slots are raw bytes (wren_host.c asks first).
  localBinary(id: number, wire: string) {
    return hosts.get(id)?.localBinary?.(wire) ?? null;
  },
  // A LocalRef_ was collected (also while its VM is being freed).
  releaseLocal(id: number, ref: number) {
    hosts.get(id)?.releaseLocal?.(ref);
  },
  // The line hook's calls. A VM without an engine never installs the hook.
  debugPoll(id: number) {
    return hosts.get(id)?.debug?.poll() ?? 0;
  },
  debugPause(id: number, reason: number, line: number) {
    return hosts.get(id)?.debug?.stop(reason, line) ?? 1;
  },
  // Host calls from code the debugger runs while the program is stopped.
  callSync(id: number, name: string, arg: string) {
    return hosts.get(id)?.debug?.callSync(name, arg) ?? "";
  },
  callBinSync(id: number, name: string, bytes: Uint8Array) {
    return hosts.get(id)?.debug?.callBinSync(name, bytes) ?? new Uint8Array(0);
  },
  // The interrupt hook's call, every few thousand loop iterations and calls.
  // Only VMs with a watchdog install that hook.
  watchdogPoll(id: number) {
    const h = hosts.get(id);
    if (!h?.watchdog || !h.running) return 0;
    return Atomics.load(h.watchdog, ABORT) === h.running ? 1 : 0;
  },
  async callBin(id: number, name: string, bytes: Uint8Array) {
    const h = defined(hosts.get(id), "hosts.get(id) must exist");
    try {
      if (isHostDisposed(h)) throw new Error("wren: VM disposed");
      const result = await h.callBin(name, bytes);
      if (isHostDisposed(h)) throw new Error("wren: VM disposed");
      return result;
    } catch (error) {
      h.error = errorMessage(error);
      return new Uint8Array(0);
    }
  },
};

// One suspended stack per Emscripten module. In the main backend this queue
// spans all VMs; a worker has one module and one VM, so only that VM waits.
let tail = Promise.resolve();
function enqueue<T>(job: () => T | Promise<T>): Promise<T> {
  const p = tail.then(job, job);
  tail = p.then(noop, noop);
  return p;
}

function isHostDisposed(host: { disposed: boolean }): boolean {
  return host.disposed;
}

async function interpret(Module: WrenModule, id: number, source: string | null | undefined) {
  const ptr = allocUtf8(Module, source ?? "");
  try {
    return (await Module.ccall("wren_vm_interpret", "number", ["number", "number"], [id, ptr], {
      async: true,
    })) as number;
  } finally {
    Module._free(ptr);
  }
}

export async function createMainVM(
  host: VMHost,
  bootstrap: string,
  debug?: EngineDebug,
  watchdog?: EngineWatchdog,
  modules: Readonly<Record<string, string>> = {},
  mainPath?: string,
  checkAnnotations = false,
  randomSeed?: number,
  beforeInterpret?: () => void,
  afterInterpret?: () => void,
): Promise<WrenEngine> {
  if (randomSeed !== undefined) checkRandomSeed(randomSeed);
  const Module = await loadModule();
  const id = await enqueue(() => {
    const id = Module.ccall(
      "wren_vm_new",
      "number",
      ["number"],
      [checkAnnotations ? 1 : 0],
    ) as number;
    if (id >= 0 && randomSeed !== undefined)
      Module.ccall("wren_vm_set_random_seed", null, ["number", "number"], [id, randomSeed >>> 0]);
    return id;
  });
  if (id < 0) throw new Error("wren: VM table full");
  const h: Host = {
    ...host,
    modules,
    ...(mainPath ? { mainPath } : {}),
    error: "",
    disposed: false,
    debug: null,
    watchdog: null,
    running: 0,
  };
  hosts.set(id, h);
  const pending = new Set<(error: Error) => void>();
  const vm: WrenEngine = {
    id,
    alive: () => !h.disposed,
    inspectGlobals: () =>
      enqueue(() => {
        if (isHostDisposed(h)) throw new Error("wren: VM disposed");
        const globals: WrenDebugVariable[] = [];
        const count = Module._wren_debug_variable_count(id, -1);
        for (let i = 0; i < count; i++) {
          let ptr = Module._wren_debug_variable(id, -1, i);
          if (!ptr) continue;
          const fields: string[] = [];
          for (let field = 0; field < 4; field++) {
            const value = Module.UTF8ToString(ptr);
            fields.push(value);
            ptr += Module.lengthBytesUTF8(value) + 1;
          }
          globals.push({
            name: fields[0],
            type: fields[1],
            value: fields[2],
            children: Number(fields[3]) || 0,
          });
        }
        return globals;
      }),
    interpret(source, opts?: InterpretOptions) {
      if (h.disposed) return Promise.reject(new Error("wren: VM disposed"));
      if (opts?.debug && !debug) return Promise.reject(new Error("wren: VM has no debugger"));
      return new Promise<number>((resolve, reject) => {
        pending.add(reject);
        void enqueue(async () => {
          if (isHostDisposed(h)) throw new Error("wren: VM disposed");
          beforeInterpret?.();
          // An End names the interpret it was aimed at (its watchTag), so
          // one that arrived as an earlier interpret finished cannot end this
          // one, and one sent before the worker got here is not lost. (This
          // used to clear the word here, which erased an End the page sent
          // while the interpret was still queued: on a starved runner the
          // budget ran out first, and `while (true) {}` was never ended.)
          h.running = opts?.watchTag ?? 0;
          try {
            if (!opts?.debug) return await interpret(Module, id, source);
            if (opts.debugOffset !== undefined) h.debug?.setOffset(opts.debugOffset);
            h.debug?.arm(true, opts.stepInto === true);
            try {
              return await interpret(Module, id, source);
            } finally {
              h.debug?.arm(false);
            }
          } finally {
            h.running = 0;
            afterInterpret?.();
          }
        })
          .then(resolve, reject)
          .finally(() => pending.delete(reject));
      });
    },
    setRandomSeed(seed) {
      if (h.disposed) return Promise.reject(new Error("wren: VM disposed"));
      try {
        checkRandomSeed(seed);
      } catch (error) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the exact failure from checkRandomSeed, including non-Error throws.
        return Promise.reject(error);
      }
      // Queued like an interpret: never under a suspended ASYNCIFY stack.
      return enqueue(() => {
        if (isHostDisposed(h)) throw new Error("wren: VM disposed");
        Module.ccall("wren_vm_set_random_seed", null, ["number", "number"], [id, seed >>> 0]);
      });
    },
    replaceMethods(target, source) {
      if (h.disposed) return Promise.reject(new Error("wren: VM disposed"));
      return new Promise((resolve, reject) => {
        pending.add(reject);
        // Queued like an interpret: never under a suspended ASYNCIFY stack.
        void enqueue(() => {
          if (isHostDisposed(h)) throw new Error("wren: VM disposed");
          const targetPtr = allocUtf8(Module, target);
          const sourcePtr = allocUtf8(Module, source);
          try {
            const code = Module.ccall(
              "wren_vm_replace_methods",
              "number",
              ["number", "number", "number"],
              [id, targetPtr, sourcePtr],
            ) as number;
            const detail = Module.ccall("wren_vm_replace_detail", "string", [], []) as string;
            return { code, detail };
          } finally {
            Module._free(targetPtr);
            Module._free(sourcePtr);
          }
        })
          .then(resolve, reject)
          .finally(() => pending.delete(reject));
      });
    },
    dispose() {
      return promiseFrom(() => {
        if (h.disposed) return;
        h.disposed = true;
        for (const reject of pending) reject(new Error("wren: VM disposed"));
        pending.clear();
        // Never free a VM under a suspended ASYNCIFY stack. Main-thread VMs
        // cannot interrupt compute or cancel an already-started host promise.
        void enqueue(() => {
          Module.ccall("wren_vm_free", null, ["number"], [id]);
          hosts.delete(id);
        });
      });
    },
  };
  try {
    if (await vm.interpret(bootstrap)) throw new Error("wren: bootstrap failed");
    // Enabled after the bootstrap, so its declarations are not the caller's.
    if (debug)
      h.debug = createDebugEngine(
        Module,
        id,
        debug.control,
        debug.mailbox,
        debug.offset,
        debug.send,
        debug.stopOnErrors,
        debug.trace,
      );
    else Module._wren_debug_enable(id, 0);
    if (watchdog) {
      h.watchdog = new Int32Array(watchdog.control);
      Module._wren_watchdog_enable(id);
    }
    return vm;
  } catch (error) {
    try {
      await vm.dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Wren startup and cleanup both failed");
    }
    throw error;
  }
}

function allocUtf8(Module: WrenModule, str: string) {
  const bytes = Module.lengthBytesUTF8(str) + 1;
  const ptr = Module._malloc(bytes);
  Module.stringToUTF8(str, ptr, bytes);
  return ptr;
}
