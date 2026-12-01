// Loads vendor/wren/wren.wasm (the Wren VM plus vendor/wren/wren_host.c) and
// implements everything the module imports, in typed TypeScript: there is no
// Emscripten JavaScript glue. It runs the same in a page, a worker, Bun and a
// scriptc executable, because the module comes through the realm's wasm host
// (sdk/platform/wasm.ts) and nothing here touches a browser or Node API.
//
// What the glue used to do and this file does instead:
// - the imports: wren_host.c's `env.host_*` functions, forwarded to the
//   caller's WrenCallbacks; WASI's `clock_time_get`; and
//   `emscripten_notify_memory_growth`, after which the memory views are
//   taken again (a grown memory has a new buffer);
// - UTF-8 in and out of the heap (the glue's loops, ported as they were);
// - Asyncify's half: `host_call` and `host_call_bin` are the module's only
//   suspending imports (build.sh's ASYNCIFY_IMPORTS). One of them starts the
//   host's promise, unwinds the wasm stack into a data block and returns to
//   `interpret`, whose promise waits; when the host answers, the stack is
//   rewound by calling `wren_vm_interpret` again, and the import, called
//   again with the same arguments, returns the answer instead of starting a
//   second call. An interpret may suspend any number of times.
//
// Every string crosses as a malloc'd pointer, so unlike the glue's `ccall`
// nothing is ever placed on the C stack (no stackSave/stackAlloc).

import {
  isWasmFunction,
  isWasmMemory,
  type WasmHost,
  type WasmImportModule,
  type WasmImports,
  type WasmInstance,
  type WasmMemory,
} from "../platform/wasm.ts";

// This module imports nothing else of the tree, so a host that compiles its
// whole import graph (scriptc) takes only the loader and the seam.

/** A value crossing `LocalHost_.local`, either way. */
export type LocalValue = number | string | boolean | Uint8Array | null | undefined;

/** What the module asks of its embedder, by VM id (wren_host.c's imports). */
export interface WrenCallbacks {
  write(id: number, text: string): void;
  error(
    id: number,
    type: number,
    module: string,
    line: number,
    message: string,
    context: number,
  ): void;
  /** `__Host.call`: a value returns on the current stack; a promise parks
   *  the fiber until it settles. Must not
   *  reject (the suspended stack could never be resumed): report through the
   *  answer instead. */
  call(id: number, name: string, arg: string, context: number): string | Promise<string>;
  /** `__Host.callBin`, the binary twin of `call`. Must not reject either. */
  callBin(
    id: number,
    name: string,
    bytes: Uint8Array,
    context: number,
  ): Uint8Array | Promise<Uint8Array>;
  /** Host calls made while the debugger has the program stopped. */
  callSync(id: number, name: string, arg: string, context: number): string;
  callBinSync(id: number, name: string, bytes: Uint8Array, context: number): Uint8Array;
  /** Consumes the last host rejection synchronously; empty means success. */
  takeError?(id: number): string;
  /** An `import`'s module source, or null when there is no such module. */
  loadModule(id: number, name: string): string | null;
  /** An import's canonical name, or null to keep it as written. */
  resolveModule(id: number, importer: string, name: string): string | null;
  /** `LocalHost_.local`, answered in this thread. A thrown error with a string
   *  `localMiss` names a module to load first (sdk/wren/local-loader.ts). */
  callLocal(id: number, args: LocalValue[], context: number): LocalValue;
  /** Which of a local member's slots are raw bytes. */
  localBinary(id: number, wire: string): readonly number[] | null;
  releaseLocal(id: number, ref: number): void;
  debugPoll(id: number): number;
  debugPause(id: number, reason: number, line: number, context: number): number;
  watchdogPoll(id: number): number;
}

/** The loaded module: wren_host.c's exports by their C names, the heap's
 *  allocator, its UTF-8 helpers, and `interpret`, the one call that may
 *  suspend. */
export interface WrenWasm {
  wren_vm_new(checkAnnotations: number): number;
  /** wren_vm_interpret through Asyncify: settles once the program has run,
   *  however many host calls it waited on. One at a time per module. */
  interpret(id: number, source: number): Promise<number>;
  wren_vm_free(id: number): void;
  wren_vm_set_random_seed(id: number, seed: number): void;
  wren_vm_replace_methods(id: number, target: number, source: number): number;
  wren_vm_replace_detail(): number;
  wren_watchdog_enable(id: number): void;
  wren_debug_enable(id: number, offset: number): void;
  wren_debug_set_offset(id: number, offset: number): void;
  wren_debug_arm(id: number, armed: number, stepInto: number): void;
  wren_debug_clear_breakpoints(id: number): void;
  wren_debug_add_breakpoint(id: number, line: number): void;
  wren_debug_frame_count(id: number): number;
  wren_debug_frame_line(id: number, frame: number): number;
  wren_debug_frame_module(id: number, frame: number): number;
  wren_debug_frame_function(id: number, frame: number): number;
  wren_debug_variable_count(id: number, frame: number): number;
  wren_debug_variable(id: number, frame: number, index: number): number;
  wren_debug_error(id: number): number;
  wren_debug_set_line(id: number, line: number): number;
  wren_debug_interpret(id: number, source: number): number;
  wren_debug_evaluate(id: number, frame: number, source: number, expression: number): number;
  wren_debug_release_results(id: number): void;
  wren_debug_children(id: number, kind: number, a: number, b: number, path: number): number;
  wren_debug_children_count(): number;
  wren_debug_stop_on_errors(id: number, on: number): void;
  malloc(bytes: number): number;
  free(ptr: number): void;
  /** The UTF-8 string at `ptr`, up to its NUL or `maxBytes` bytes. */
  utf8ToString(ptr: number, maxBytes?: number): string;
  /** The UTF-8 length of `text`, without a NUL. */
  utf8Length(text: string): number;
  /** Writes `text` and a NUL at `ptr`, in at most `maxBytes` bytes. */
  writeUtf8(text: string, ptr: number, maxBytes: number): void;
}

/** The vendored module (vendor/wren/build.sh builds it). */
export const WREN_WASM_URL = new URL("../../vendor/wren/wren.wasm", import.meta.url);

// Asyncify's states (the binaryen pass's own numbering).
const NORMAL = 0;
const UNWINDING = 1;
const REWINDING = 2;
/** The unwound stack's room (build.sh's ASYNCIFY_STACK_SIZE). */
const ASYNCIFY_STACK = 65536;

// WASI errno values clock_time_get answers.
const EINVAL = 28;

type Exports = Readonly<Record<string, unknown>>;
type Export0 = () => unknown;
type Export1 = (a: number) => unknown;
type Export2 = (a: number, b: number) => unknown;
type Export3 = (a: number, b: number, c: number) => unknown;
type Export4 = (a: number, b: number, c: number, d: number) => unknown;
type Export5 = (a: number, b: number, c: number, d: number, e: number) => unknown;

// An export, bound once into a closure of its arity. The narrowed function is
// only ever called where it was narrowed: scriptc holds no `Function` value.
function missing(name: string): never {
  throw new Error(`wren.wasm exports no function ${name}`);
}
function export0(exports: Exports, name: string): Export0 {
  const f = exports[name];
  if (!isWasmFunction(f)) return missing(name);
  // The vendored Wren ABI fixes this export's arguments; its result remains checked unknown.
  const invoke = f as Export0;
  return (): unknown => invoke();
}
function export1(exports: Exports, name: string): Export1 {
  const f = exports[name];
  if (!isWasmFunction(f)) return missing(name);
  // The vendored Wren ABI fixes this export's arguments; its result remains checked unknown.
  const invoke = f as Export1;
  return (a: number): unknown => invoke(a);
}
function export2(exports: Exports, name: string): Export2 {
  const f = exports[name];
  if (!isWasmFunction(f)) return missing(name);
  // The vendored Wren ABI fixes this export's arguments; its result remains checked unknown.
  const invoke = f as Export2;
  return (a: number, b: number): unknown => invoke(a, b);
}
function export3(exports: Exports, name: string): Export3 {
  const f = exports[name];
  if (!isWasmFunction(f)) return missing(name);
  // The vendored Wren ABI fixes this export's arguments; its result remains checked unknown.
  const invoke = f as Export3;
  return (a: number, b: number, c: number): unknown => invoke(a, b, c);
}
function export4(exports: Exports, name: string): Export4 {
  const f = exports[name];
  if (!isWasmFunction(f)) return missing(name);
  // The vendored Wren ABI fixes this export's arguments; its result remains checked unknown.
  const invoke = f as Export4;
  return (a: number, b: number, c: number, d: number): unknown => invoke(a, b, c, d);
}
function export5(exports: Exports, name: string): Export5 {
  const f = exports[name];
  if (!isWasmFunction(f)) return missing(name);
  // The vendored Wren ABI fixes this export's arguments; its result remains checked unknown.
  const invoke = f as Export5;
  return (a: number, b: number, c: number, d: number, e: number): unknown => invoke(a, b, c, d, e);
}

function asNumber(value: unknown, name: string): number {
  if (typeof value !== "number") throw new Error(`wren.wasm: ${name} returned ${typeof value}`);
  return value;
}

/** The thrown value's local-miss module, if it is one (local-loader.ts). */
function localMiss(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("localMiss" in error)) return null;
  const miss = error.localMiss;
  return typeof miss === "string" ? miss : null;
}

const decoder = new TextDecoder();

/** Instantiates the Wren module through `host` and binds its imports to
 *  `callbacks`. Each call makes an independent module (its own heap and VM
 *  table). `url` names another build (the hook benchmark's baseline). */
export function loadWren(
  host: WasmHost,
  callbacks: WrenCallbacks,
  url: URL = WREN_WASM_URL,
): Promise<WrenWasm> {
  // Built synchronously, then bound to the instance: no async frame holds
  // the module's state (scriptc compiles this shape; one async function
  // holding all of it, it did not).
  const module = wrenModule(callbacks);
  return host.instantiate(url, module.imports).then((instance) => module.bind(instance));
}

/** The exports the imports themselves call, bound once the module exists. */
interface Core {
  interpret: Export2;
  malloc: Export1;
  free: Export1;
  startUnwind: Export1;
  stopUnwind: Export0;
  startRewind: Export1;
  stopRewind: Export0;
}

function wrenModule(callbacks: WrenCallbacks): {
  imports: WasmImports;
  bind(instance: WasmInstance): WrenWasm;
} {
  let core: Core | null = null;
  function bound(): Core {
    if (!core) throw new Error("wren.wasm: called before it was instantiated");
    return core;
  }
  let memory: WasmMemory | null = null;
  let u8 = new Uint8Array(0);
  let i32 = new Int32Array(0);
  let u32 = new Uint32Array(0);
  let f64 = new Float64Array(0);
  // Retaken after every growth (emscripten_notify_memory_growth). Read the
  // views AFTER any call that may allocate, never across one.
  function takeViews(): void {
    if (!memory) throw new Error("wren.wasm: memory used before it was exported");
    const buffer = memory.buffer;
    u8 = new Uint8Array(buffer);
    i32 = new Int32Array(buffer);
    u32 = new Uint32Array(buffer);
    f64 = new Float64Array(buffer);
  }

  function malloc(bytes: number): number {
    return asNumber(bound().malloc(bytes), "malloc");
  }
  function free(ptr: number): void {
    bound().free(ptr);
  }
  function rawInterpret(id: number, source: number): unknown {
    return bound().interpret(id, source);
  }
  function asyncifyStartUnwind(block: number): void {
    bound().startUnwind(block);
  }
  function asyncifyStopUnwind(): void {
    bound().stopUnwind();
  }
  function asyncifyStartRewind(block: number): void {
    bound().startRewind(block);
  }
  function asyncifyStopRewind(): void {
    bound().stopRewind();
  }

  // ── UTF-8 (the glue's helpers, as they were) ────────────────────────────
  function utf8ToString(ptr: number, maxBytes?: number, lengthCounted = false): string {
    if (!ptr) return "";
    const heap = u8;
    let idx = ptr;
    const maxIdx = maxBytes === undefined ? Infinity : ptr + maxBytes;
    let end = idx;
    while (end < maxIdx && (lengthCounted || heap[end])) ++end;
    if (end - idx > 16) return decoder.decode(heap.subarray(idx, end));
    let str = "";
    while (idx < end) {
      let u0 = requiredWord(heap[idx++]);
      if (!(u0 & 128)) {
        str += String.fromCharCode(u0);
        continue;
      }
      const u1 = requiredWord(heap[idx++]) & 63;
      if ((u0 & 224) === 192) {
        str += String.fromCharCode(((u0 & 31) << 6) | u1);
        continue;
      }
      const u2 = requiredWord(heap[idx++]) & 63;
      if ((u0 & 240) === 224) u0 = ((u0 & 15) << 12) | (u1 << 6) | u2;
      else u0 = ((u0 & 7) << 18) | (u1 << 12) | (u2 << 6) | (requiredWord(heap[idx++]) & 63);
      if (u0 < 65536) str += String.fromCharCode(u0);
      else {
        const ch = u0 - 65536;
        str += String.fromCharCode(55296 | (ch >> 10), 56320 | (ch & 1023));
      }
    }
    return str;
  }

  function utf8Length(text: string): number {
    let len = 0;
    for (let i = 0; i < text.length; ++i) {
      const c = text.charCodeAt(i);
      if (c <= 127) len++;
      else if (c <= 2047) len += 2;
      else if (c >= 55296 && c <= 57343) {
        len += 4;
        ++i;
      } else len += 3;
    }
    return len;
  }

  function writeUtf8(text: string, ptr: number, maxBytes: number): void {
    if (!(maxBytes > 0)) return;
    const heap = u8;
    let out = ptr;
    const endIdx = ptr + maxBytes - 1;
    for (let i = 0; i < text.length; ++i) {
      const u = requiredWord(text.codePointAt(i));
      if (u <= 127) {
        if (out >= endIdx) break;
        heap[out++] = u;
      } else if (u <= 2047) {
        if (out + 1 >= endIdx) break;
        heap[out++] = 192 | (u >> 6);
        heap[out++] = 128 | (u & 63);
      } else if (u <= 65535) {
        if (out + 2 >= endIdx) break;
        heap[out++] = 224 | (u >> 12);
        heap[out++] = 128 | ((u >> 6) & 63);
        heap[out++] = 128 | (u & 63);
      } else {
        if (out + 3 >= endIdx) break;
        heap[out++] = 240 | (u >> 18);
        heap[out++] = 128 | ((u >> 12) & 63);
        heap[out++] = 128 | ((u >> 6) & 63);
        heap[out++] = 128 | (u & 63);
        i++;
      }
    }
    heap[out] = 0;
  }

  /** A malloc'd, NUL-terminated copy of `text`. */
  function newUtf8(text: string): number {
    const size = utf8Length(text) + 1;
    const ptr = malloc(size);
    if (ptr) writeUtf8(text, ptr, size);
    return ptr;
  }

  /** A malloc'd copy of `bytes`, stored through the C out-params. */
  function returnBytes(bytes: Uint8Array, outBuf: number, outLen: number): void {
    const buf = malloc(bytes.length || 1);
    u8.set(bytes, buf);
    u32[outBuf >> 2] = buf;
    i32[outLen >> 2] = bytes.length;
  }

  // ── Asyncify ────────────────────────────────────────────────────────────
  let state = NORMAL;
  /** The data block of the stack unwound now (0 when none). */
  let data = 0;
  /** The block every suspension unwinds into (0 until the first). */
  let block = 0;
  /** What the suspended import returns once it is rewound. */
  let sleepValue = 0;
  /** The arguments of the interpret whose stack is unwound. */
  let suspendedId = 0;
  let suspendedSource = 0;
  /** Settles the waiting interpret once its stack finishes. */
  let settle: { resolve(code: number): void; reject(error: unknown): void } | null = null;
  /** Nonzero while an interpret has not finished (suspended or running). */
  let interpreting = false;

  /** Unwinds the stack the import was called on; `answer` resumes it. */
  function suspend(answer: Promise<number>): number {
    if (!interpreting) throw new Error("wren.wasm: a host call suspended outside interpret");
    state = UNWINDING;
    // The block: [stack start, stack end, unused] then the stack itself. One
    // per module, made on the first suspension and kept: at most one stack is
    // ever unwound (interpret refuses a second), and a malloc and free per
    // host call were two more export round trips each time.
    if (!block) block = malloc(12 + ASYNCIFY_STACK);
    if (!block) throw new Error("wren.wasm: no memory to suspend a host call");
    u32[block >> 2] = block + 12;
    u32[(block + 4) >> 2] = block + 12 + ASYNCIFY_STACK;
    data = block;
    asyncifyStartUnwind(data);
    // A rejection never resumes the stack (WrenCallbacks.call must not reject).
    void answer.then(resume);
    return 0;
  }

  /** The import's second call, as the stack is rewound into it. */
  function rewound(): number {
    state = NORMAL;
    asyncifyStopRewind();
    data = 0;
    return sleepValue;
  }

  /** After the interpret export returned: did it unwind, or finish? */
  function returned(): boolean {
    if (data && state === UNWINDING) {
      state = NORMAL;
      asyncifyStopUnwind();
      return false;
    }
    return true;
  }

  function resume(value: number): void {
    sleepValue = value;
    state = REWINDING;
    asyncifyStartRewind(data);
    let code = 0;
    let failure: unknown = null;
    let failed = false;
    try {
      code = asNumber(rawInterpret(suspendedId, suspendedSource), "wren_vm_interpret");
    } catch (error) {
      failed = true;
      failure = error;
    }
    // Suspended again: the next answer rewinds it.
    if (!failed && !returned()) return;
    const done = settle;
    settle = null;
    interpreting = false;
    if (!done) throw failed ? failure : new Error("wren.wasm: nobody waits for this interpret");
    if (failed) done.reject(failure);
    else done.resolve(code);
  }

  function interpret(id: number, source: number): Promise<number> {
    if (interpreting) {
      return Promise.reject(new Error("wren.wasm: an interpret is already running"));
    }
    interpreting = true;
    suspendedId = id;
    suspendedSource = source;
    let code: number;
    try {
      code = asNumber(rawInterpret(id, source), "wren_vm_interpret");
    } catch (error) {
      interpreting = false;
      return new Promise<number>(() => {
        throw error;
      });
    }
    if (returned()) {
      interpreting = false;
      return Promise.resolve(code);
    }
    return new Promise<number>((resolve, reject) => {
      settle = { resolve, reject };
    });
  }

  // ── Imports ─────────────────────────────────────────────────────────────
  // Two separate records, each typed as a module of imports: scriptc compiles
  // the import object only when every module in it has that one type.
  const env: WasmImportModule = {
    host_write(id: number, text: number): void {
      callbacks.write(id, utf8ToString(text));
    },
    host_error(
      id: number,
      type: number,
      module: number,
      line: number,
      message: number,
      context: number,
    ): void {
      callbacks.error(id, type, utf8ToString(module), line, utf8ToString(message), context);
    },
    host_call(id: number, name: number, arg: number, context: number): number {
      if (state === REWINDING) return rewound();
      const answer = callbacks.call(id, utf8ToString(name), utf8ToString(arg), context);
      return typeof answer === "string"
        ? newUtf8(answer)
        : suspend(answer.then((result) => newUtf8(result)));
    },
    host_call_bin(
      id: number,
      name: number,
      arg: number,
      argLen: number,
      outBuf: number,
      outLen: number,
      context: number,
    ): void {
      if (state === REWINDING) {
        rewound();
        return;
      }
      // Copied before the stack unwinds: the Wren-owned buffer (and the view,
      // once the memory grows) is only stable until then.
      const bytes = u8.slice(arg, arg + argLen);
      const answer = callbacks.callBin(id, utf8ToString(name), bytes, context);
      if (answer instanceof Uint8Array) {
        returnBytes(answer, outBuf, outLen);
        return;
      }
      suspend(
        answer.then((result) => {
          returnBytes(result, outBuf, outLen);
          return 0;
        }),
      );
    },
    host_take_error(id: number): number {
      const error = callbacks.takeError?.(id) ?? "";
      return error ? newUtf8(error) : 0;
    },
    host_call_sync(id: number, name: number, arg: number, context: number): number {
      return newUtf8(callbacks.callSync(id, utf8ToString(name), utf8ToString(arg), context));
    },
    host_call_bin_sync(
      id: number,
      name: number,
      arg: number,
      argLen: number,
      outBuf: number,
      outLen: number,
      context: number,
    ): void {
      const bytes = callbacks.callBinSync(
        id,
        utf8ToString(name),
        u8.slice(arg, arg + argLen),
        context,
      );
      returnBytes(bytes, outBuf, outLen);
    },
    host_load_module(id: number, name: number): number {
      const source = callbacks.loadModule(id, utf8ToString(name));
      return source === null ? 0 : newUtf8(source);
    },
    host_resolve_module(id: number, importer: number, name: number): number {
      const resolved = callbacks.resolveModule(id, utf8ToString(importer), utf8ToString(name));
      return resolved === null ? 0 : newUtf8(resolved);
    },
    host_call_local(
      id: number,
      argc: number,
      tags: number,
      nums: number,
      strs: number,
      lens: number,
      num: number,
      str: number,
      len: number,
      context: number,
    ): number {
      const args: LocalValue[] = [];
      // Wren strings are length-counted; embedded NULs are characters.
      const text = (i: number) =>
        utf8ToString(requiredWord(u32[(strs >> 2) + i]), i32[(lens >> 2) + i], true);
      // The member (slot 0, its wire name) says which String slots are raw
      // bytes (an image): those arrive as a copy of the bytes, not as text.
      const binary = argc > 0 && u8[tags] === 1 ? callbacks.localBinary(id, text(0)) : null;
      for (let i = 0; i < argc; i++) {
        const tag = u8[tags + i];
        if (tag === 0) args.push(f64[(nums >> 3) + i]);
        else if (tag === 1 && binary && binary.includes(i)) {
          const ptr = requiredWord(u32[(strs >> 2) + i]);
          args.push(u8.slice(ptr, ptr + requiredWord(i32[(lens >> 2) + i])));
        } else if (tag === 1) args.push(text(i));
        else if (tag === 2) args.push(f64[(nums >> 3) + i] !== 0);
        else if (tag === 3) args.push(null);
        else args.push(undefined);
      }
      let result: LocalValue;
      let tag: number;
      try {
        result = callbacks.callLocal(id, args, context);
        tag =
          typeof result === "number"
            ? 0
            : typeof result === "string"
              ? 1
              : typeof result === "boolean"
                ? 2
                : 3;
      } catch (error) {
        // A module whose bindings load on first use: fn_local loads it and
        // calls again.
        const miss = localMiss(error);
        result = miss ?? (error instanceof Error ? error.message : String(error));
        tag = miss !== null ? 6 : 5;
      }
      if (tag === 0 && typeof result === "number") f64[num >> 3] = result;
      else if (tag === 2) f64[num >> 3] = result ? 1 : 0;
      else if (typeof result === "string") {
        const bytes = utf8Length(result);
        const buf = malloc(bytes + 1);
        writeUtf8(result, buf, bytes + 1);
        u32[str >> 2] = buf;
        i32[len >> 2] = bytes;
      }
      return tag;
    },
    host_local_release(vm: number, ref: number): void {
      callbacks.releaseLocal(vm, ref);
    },
    host_watchdog_poll(id: number): number {
      return callbacks.watchdogPoll(id);
    },
    host_debug_poll(id: number): number {
      return callbacks.debugPoll(id);
    },
    host_debug_pause(id: number, reason: number, line: number, context: number): number {
      return callbacks.debugPause(id, reason, line, context);
    },
    emscripten_notify_memory_growth(_index: number): void {
      takeViews();
    },
  };
  const wasi: WasmImportModule = {
    clock_time_get(clock: number, _precision: bigint, time: number): number {
      // 0 realtime; 1 monotonic, 2 process and 3 thread CPU time all read
      // the monotonic clock, as the glue did.
      if (!(clock >= 0 && clock <= 3)) return EINVAL;
      const now = clock === 0 ? Date.now() : performance.now();
      // Nanoseconds as a little-endian u64, written as its two 32-bit
      // halves (exact: both are whole numbers a double holds).
      const ns = Math.round(now * 1e3 * 1e3);
      const high = Math.floor(ns / 4294967296);
      u32[time >> 2] = ns - high * 4294967296;
      u32[(time >> 2) + 1] = high;
      return 0;
    },
  };

  return { imports: { env, wasi_snapshot_preview1: wasi }, bind };

  function bind(instance: WasmInstance): WrenWasm {
    const exports = instance.exports;
    const exported = exports.memory;
    if (!isWasmMemory(exported)) throw new Error("wren.wasm exports no memory");
    memory = exported;
    takeViews();

    core = {
      interpret: export2(exports, "wren_vm_interpret"),
      malloc: export1(exports, "malloc"),
      free: export1(exports, "free"),
      startUnwind: export1(exports, "asyncify_start_unwind"),
      stopUnwind: export0(exports, "asyncify_stop_unwind"),
      startRewind: export1(exports, "asyncify_start_rewind"),
      stopRewind: export0(exports, "asyncify_stop_rewind"),
    };
    const vmNew = export1(exports, "wren_vm_new");
    const replaceMethods = export3(exports, "wren_vm_replace_methods");
    const replaceDetail = export0(exports, "wren_vm_replace_detail");
    const vmFree = export1(exports, "wren_vm_free");
    const setRandomSeed = export2(exports, "wren_vm_set_random_seed");
    const watchdogEnable = export1(exports, "wren_watchdog_enable");
    const debugEnable = export2(exports, "wren_debug_enable");
    const debugSetOffset = export2(exports, "wren_debug_set_offset");
    const debugArm = export3(exports, "wren_debug_arm");
    const debugClearBreakpoints = export1(exports, "wren_debug_clear_breakpoints");
    const debugAddBreakpoint = export2(exports, "wren_debug_add_breakpoint");
    const debugFrameCount = export1(exports, "wren_debug_frame_count");
    const debugFrameLine = export2(exports, "wren_debug_frame_line");
    const debugFrameModule = export2(exports, "wren_debug_frame_module");
    const debugFrameFunction = export2(exports, "wren_debug_frame_function");
    const debugVariableCount = export2(exports, "wren_debug_variable_count");
    const debugVariable = export3(exports, "wren_debug_variable");
    const debugError = export1(exports, "wren_debug_error");
    const debugSetLine = export2(exports, "wren_debug_set_line");
    const debugInterpret = export2(exports, "wren_debug_interpret");
    const debugEvaluate = export4(exports, "wren_debug_evaluate");
    const debugReleaseResults = export1(exports, "wren_debug_release_results");
    const debugChildren = export5(exports, "wren_debug_children");
    const debugChildrenCount = export0(exports, "wren_debug_children_count");
    const debugStopOnErrors = export2(exports, "wren_debug_stop_on_errors");
    const n = asNumber;

    // A reactor: its constructors run once, before anything else.
    export0(exports, "_initialize")();

    return {
      wren_vm_new: (checkAnnotations) => n(vmNew(checkAnnotations), "wren_vm_new"),
      interpret,
      wren_vm_free: (id) => void vmFree(id),
      wren_vm_set_random_seed: (id, seed) => void setRandomSeed(id, seed),
      wren_vm_replace_methods: (id, target, source) =>
        n(replaceMethods(id, target, source), "wren_vm_replace_methods"),
      wren_vm_replace_detail: () => n(replaceDetail(), "wren_vm_replace_detail"),
      wren_watchdog_enable: (id) => void watchdogEnable(id),
      wren_debug_enable: (id, offset) => void debugEnable(id, offset),
      wren_debug_set_offset: (id, offset) => void debugSetOffset(id, offset),
      wren_debug_arm: (id, armed, stepInto) => void debugArm(id, armed, stepInto),
      wren_debug_clear_breakpoints: (id) => void debugClearBreakpoints(id),
      wren_debug_add_breakpoint: (id, line) => void debugAddBreakpoint(id, line),
      wren_debug_frame_count: (id) => n(debugFrameCount(id), "wren_debug_frame_count"),
      wren_debug_frame_line: (id, frame) => n(debugFrameLine(id, frame), "wren_debug_frame_line"),
      wren_debug_frame_module: (id, frame) =>
        n(debugFrameModule(id, frame), "wren_debug_frame_module"),
      wren_debug_frame_function: (id, frame) =>
        n(debugFrameFunction(id, frame), "wren_debug_frame_function"),
      wren_debug_variable_count: (id, frame) =>
        n(debugVariableCount(id, frame), "wren_debug_variable_count"),
      wren_debug_variable: (id, frame, index) =>
        n(debugVariable(id, frame, index), "wren_debug_variable"),
      wren_debug_error: (id) => n(debugError(id), "wren_debug_error"),
      wren_debug_set_line: (id, line) => n(debugSetLine(id, line), "wren_debug_set_line"),
      wren_debug_interpret: (id, source) => n(debugInterpret(id, source), "wren_debug_interpret"),
      wren_debug_evaluate: (id, frame, source, expression) =>
        n(debugEvaluate(id, frame, source, expression), "wren_debug_evaluate"),
      wren_debug_release_results: (id) => void debugReleaseResults(id),
      wren_debug_children: (id, kind, a, b, path) =>
        n(debugChildren(id, kind, a, b, path), "wren_debug_children"),
      wren_debug_children_count: () => n(debugChildrenCount(), "wren_debug_children_count"),
      wren_debug_stop_on_errors: (id, on) => void debugStopOnErrors(id, on),
      malloc,
      free,
      utf8ToString,
      utf8Length,
      writeUtf8,
    };
  }
}

/** Values read from the pinned ABI's allocated word slots must exist. */
function requiredWord(value: number | undefined): number {
  if (value === undefined) throw new Error("wren.wasm: missing allocated word");
  return value;
}
