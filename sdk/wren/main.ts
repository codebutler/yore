import { defined } from "./invariants.ts";
// In-thread engine. Also runs inside each worker, without stdlib/DOM imports.
import { checkRandomSeed } from "./random-seed.ts";
import { resolveModuleName } from "./module-names.ts";
import { wasmHost } from "../platform/wasm.ts";
import { loadWren, type WrenCallbacks, type WrenWasm } from "./wasm.ts";
import type { createDebugEngine, DebugEngine, DebugMessage } from "./debug-engine.ts";
import { ABORT, ABORT_ANY } from "./debug-protocol.ts";
import { LOCAL_LOAD } from "./local-loader.ts";
import { POST, POST_ARGS } from "./host-source.ts";
import {
  errorMessage,
  type InterpretOptions,
  type LocalValue,
  type VMHost,
  type WrenEngine,
  type WrenDebugVariable,
} from "./types.ts";
import { promiseFrom } from "../std/promise.ts";

// One Wren module per realm (its heap holds every VM this realm makes),
// loaded through the realm's wasm host on first use.
let modulePromise: Promise<WrenWasm> | null = null;
function loadModule(): Promise<WrenWasm> {
  if (!modulePromise) modulePromise = loadWren(wasmHost(), callbacks);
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
  /** The debugger (debug-engine.ts), which the worker's composition hands
   *  in (vm-worker.ts): the page's VM never debugs, so a packaged app's
   *  run time carries none of it. */
  create: typeof createDebugEngine;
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

// Rejections must return to the suspended stack normally. The C bridge then
// consumes the saved error synchronously and aborts the fiber.
const callbacks: WrenCallbacks = {
  write(id: number, text: string) {
    const h = hosts.get(id);
    if (h && !h.disposed) h.write(text);
  },
  // An `import`'s module source (wren_host.c's loadModuleFn): synchronous,
  // registered with the VM before it ran anything. null: no such module.
  loadModule(id: number, name: string) {
    const h = hosts.get(id);
    return h && Object.hasOwn(h.modules, name) ? (h.modules[name] ?? null) : null;
  },
  // An import's canonical name (wren_host.c's resolveModuleFn): a Wrench
  // library's absolute path; null keeps the name as written.
  resolveModule(id: number, importer: string, name: string) {
    return resolveModuleName(importer, name, hosts.get(id)?.mainPath);
  },
  error(id: number, type: number, module: string, line: number, message: string, context: number) {
    const h = hosts.get(id);
    if (h && !h.disposed) h.onError(type, module, line, message, false, context);
  },
  // The error the last host call failed with ("" for none), taken once.
  // Code the debugger runs inside a stop calls synchronously; its error is
  // the debug engine's.
  takeError(id: number) {
    const h = hosts.get(id);
    if (!h) return "";
    const nested = h.debug?.takeSyncError() ?? "";
    const error = h.error || nested;
    h.error = "";
    return error;
  },
  call(id: number, name: string, arg: string, context: number) {
    const h = defined(hosts.get(id), "VM host missing");
    // Local bindings still load asynchronously; their errors belong to
    // fn_local, not Host's pending error.
    if (name === LOCAL_LOAD) return loadLocal(h, arg);
    const failed = (error: unknown) => {
      h.error = errorMessage(error);
      return "";
    };
    try {
      if (h.disposed) throw new Error("wren: VM disposed");
      const result = h.call(name, arg, context);
      if (typeof result === "string") {
        if (isHostDisposed(h)) throw new Error("wren: VM disposed");
        return result;
      }
      return result
        .then((answer) => {
          if (h.disposed) throw new Error("wren: VM disposed");
          return answer;
        })
        .catch((error: unknown) => failed(error));
    } catch (error) {
      return failed(error);
    }
  },
  // LocalHost_.local: synchronous, in this thread (wren_host.c's fn_local).
  callLocal(id: number, args: LocalValue[], context: number) {
    const h = hosts.get(id);
    if (!h || h.disposed) throw new Error("wren: VM disposed");
    // Host.post: a one-way call to the page, in this thread, never parked.
    // A generated post's positional slots: the frames ride last.
    if (args[0] === POST_ARGS) {
      const frames = args[args.length - 1];
      h.post?.(
        String(args[1] ?? ""),
        args.slice(2, -1),
        typeof frames === "string" ? frames : "",
        context,
      );
      return null;
    }
    if (args[0] === POST) {
      h.post?.(
        String(args[1] ?? ""),
        String(args[2] ?? ""),
        typeof args[3] === "string" ? args[3] : "",
        context,
      );
      return null;
    }
    if (!h.local) throw new Error("wren: this VM answers no local calls");
    return h.local(args, context);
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
  debugPause(id: number, reason: number, line: number, context: number) {
    return hosts.get(id)?.debug?.stop(reason, line, context) ?? 1;
  },
  // Host calls from code the debugger runs while the program is stopped.
  callSync(id: number, name: string, arg: string, context: number) {
    return hosts.get(id)?.debug?.callSync(name, arg, context) ?? "";
  },
  callBinSync(id: number, name: string, bytes: Uint8Array, context: number) {
    return hosts.get(id)?.debug?.callBinSync(name, bytes, context) ?? new Uint8Array(0);
  },
  // The interrupt hook's call, every few thousand loop iterations and calls.
  // Only VMs with a watchdog install that hook.
  watchdogPoll(id: number) {
    const h = hosts.get(id);
    if (!h?.watchdog) return 0;
    const abort = Atomics.load(h.watchdog, ABORT);
    // Disposing ends whatever runs, timed or not.
    if (abort === ABORT_ANY) return 1;
    return h.running && abort === h.running ? 1 : 0;
  },
  callBin(id: number, name: string, bytes: Uint8Array, context: number) {
    const h = defined(hosts.get(id), "VM host missing");
    const failed = (error: unknown) => {
      h.error = errorMessage(error);
      return new Uint8Array(0);
    };
    try {
      if (h.disposed) throw new Error("wren: VM disposed");
      const result = h.callBin(name, bytes, context);
      if (result instanceof Uint8Array) {
        if (isHostDisposed(h)) throw new Error("wren: VM disposed");
        return result;
      }
      return result
        .then((answer) => {
          if (h.disposed) throw new Error("wren: VM disposed");
          return answer;
        })
        .catch((error: unknown) => failed(error));
    } catch (error) {
      return failed(error);
    }
  },
};

async function loadLocal(h: Host, name: string): Promise<string> {
  try {
    if (h.disposed) throw new Error("wren: VM disposed");
    if (!h.loadLocal) throw new Error(`wren: this VM cannot load ${name}.`);
    await h.loadLocal(name);
    return "";
  } catch (error) {
    return `${name} could not be loaded: ${errorMessage(error)}`;
  }
}

// One suspended stack per Wren module. In the main backend this queue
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

async function interpret(Module: WrenWasm, id: number, source: string) {
  const ptr = allocUtf8(Module, source);
  try {
    return await Module.interpret(id, ptr);
  } finally {
    Module.free(ptr);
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
    const id = Module.wren_vm_new(checkAnnotations ? 1 : 0);
    if (id >= 0 && randomSeed !== undefined) Module.wren_vm_set_random_seed(id, randomSeed >>> 0);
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
        const count = Module.wren_debug_variable_count(id, -1);
        for (let i = 0; i < count; i++) {
          let ptr = Module.wren_debug_variable(id, -1, i);
          if (!ptr) continue;
          const fields: string[] = [];
          for (let field = 0; field < 4; field++) {
            const value = Module.utf8ToString(ptr);
            fields.push(value);
            ptr += Module.utf8Length(value) + 1;
          }
          globals.push({
            name: defined(fields[0], "required fields[0]"),
            type: defined(fields[1], "required fields[1]"),
            value: defined(fields[2], "required fields[2]"),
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
        Module.wren_vm_set_random_seed(id, seed >>> 0);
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
            const code = Module.wren_vm_replace_methods(id, targetPtr, sourcePtr);
            const detail = Module.utf8ToString(Module.wren_vm_replace_detail());
            return { code, detail };
          } finally {
            Module.free(targetPtr);
            Module.free(sourcePtr);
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
          Module.wren_vm_free(id);
          hosts.delete(id);
        });
      });
    },
  };
  try {
    // The first error the bootstrap reports says why it failed: without it a
    // program that cannot start gives no reason at all.
    let why = "";
    let starting = true;
    h.onError = (type, module, line, message, post, context) => {
      if (starting) why ||= ` (${module || "main"} line ${String(line)}: ${message})`;
      host.onError(type, module, line, message, post, context);
    };
    const failed = await vm.interpret(bootstrap);
    starting = false;
    if (failed) throw new Error(`wren: bootstrap failed${why}`);
    // Enabled after the bootstrap, so its declarations are not the caller's.
    if (debug)
      h.debug = debug.create(
        Module,
        id,
        debug.control,
        debug.mailbox,
        debug.offset,
        debug.send,
        debug.stopOnErrors,
        debug.trace,
      );
    else Module.wren_debug_enable(id, 0);
    if (watchdog) {
      h.watchdog = new Int32Array(watchdog.control);
      Module.wren_watchdog_enable(id);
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

function allocUtf8(Module: WrenWasm, str: string) {
  const bytes = Module.utf8Length(str) + 1;
  const ptr = Module.malloc(bytes);
  Module.writeUtf8(str, ptr, bytes);
  return ptr;
}
