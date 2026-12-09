// Loads vendor/aftertalk/aftertalk.wasm (AfterTalk's AppleTalk stack and AFP
// server, a WASI preview-1 reactor) and implements everything it imports, in
// typed TypeScript: there is no generated glue. Like sdk/wren/wasm.ts, the
// module comes through the realm's wasm host (sdk/platform/wasm.ts), so the
// same code runs in the station worker and under `bun test`.
//
// The imports:
// - `aftertalk.*`: four functions, forwarded to the caller's callbacks with
//   the bytes COPIED out of linear memory (the record is the module's, and
//   the memory may grow — and its buffer change — on the next call in).
// - WASI preview 1: the module declares the whole libc surface but calls
//   only `clock_time_get`, `random_get` and `environ_sizes_get` (the source
//   repo's Embed/README.md). Those, the empty argv/environ pair and stdout/
//   stderr writes (a Swift runtime failure prints before it traps) are
//   implemented; every other declared function throws, naming itself, so a
//   rebuild that starts calling one fails loudly instead of misbehaving.
//
// There is no memory-growth import, so no view of `memory.buffer` is ever
// kept: every access takes the buffer afresh.
//
// Never call into the module from inside one of its imports (the README's
// rule): the callbacks only queue; the station pump (./station.ts) hands
// everything in on a later turn.

import {
  isWasmFunction,
  isWasmMemory,
  type WasmHost,
  type WasmImportModule,
  type WasmMemory,
} from "../../../platform/wasm.ts";

/** The vendored module (vendor/aftertalk/build.sh builds it). */
export const AFTERTALK_WASM_URL = new URL(
  "../../../../vendor/aftertalk/aftertalk.wasm",
  import.meta.url,
);

/** Every import the module declares, as `module.name`. A rebuild that adds
 *  one fails `wasm.test.ts` before it fails a user. */
export const AFTERTALK_IMPORTS: readonly string[] = [
  "aftertalk.host_event",
  "aftertalk.host_log",
  "aftertalk.host_send_frame",
  "aftertalk.host_volume_call",
  "wasi_snapshot_preview1.args_get",
  "wasi_snapshot_preview1.args_sizes_get",
  "wasi_snapshot_preview1.clock_res_get",
  "wasi_snapshot_preview1.clock_time_get",
  "wasi_snapshot_preview1.environ_get",
  "wasi_snapshot_preview1.environ_sizes_get",
  "wasi_snapshot_preview1.fd_close",
  "wasi_snapshot_preview1.fd_fdstat_get",
  "wasi_snapshot_preview1.fd_filestat_get",
  "wasi_snapshot_preview1.fd_filestat_set_times",
  "wasi_snapshot_preview1.fd_prestat_dir_name",
  "wasi_snapshot_preview1.fd_prestat_get",
  "wasi_snapshot_preview1.fd_read",
  "wasi_snapshot_preview1.fd_readdir",
  "wasi_snapshot_preview1.fd_seek",
  "wasi_snapshot_preview1.fd_sync",
  "wasi_snapshot_preview1.fd_write",
  "wasi_snapshot_preview1.path_create_directory",
  "wasi_snapshot_preview1.path_filestat_get",
  "wasi_snapshot_preview1.path_filestat_set_times",
  "wasi_snapshot_preview1.path_link",
  "wasi_snapshot_preview1.path_open",
  "wasi_snapshot_preview1.path_readlink",
  "wasi_snapshot_preview1.path_remove_directory",
  "wasi_snapshot_preview1.path_rename",
  "wasi_snapshot_preview1.path_symlink",
  "wasi_snapshot_preview1.path_unlink_file",
  "wasi_snapshot_preview1.poll_oneoff",
  "wasi_snapshot_preview1.proc_exit",
  "wasi_snapshot_preview1.random_get",
];

/** Every export the module has. The loader binds all but `at_close` (a
 *  station closes by its worker ending, after serverStop has run). */
export const AFTERTALK_EXPORTS: readonly string[] = [
  "_initialize",
  "at_alloc",
  "at_close",
  "at_free",
  "at_open",
  "at_poll",
  "at_receive_frame",
  "at_request",
  "at_take_response",
  "at_volume_reply",
  "memory",
];

/** What the module tells its embedder. Each callback gets its own copy. */
export interface AfterTalkCallbacks {
  /** One Ethernet frame to transmit. */
  sendFrame(frame: Uint8Array): void;
  /** One log line: 0 trace, 1 debug, 2 info, 3 warning, 4 error. */
  log(level: number, text: string): void;
  /** One event record (`responseReady` 0x80, `sessionLost` 0x81,
   *  `serverSessionOpened` 0x82, `serverSessionClosed` 0x83,
   *  `clientAttention` 0x84); the reader switches on its op. */
  event(record: Uint8Array): void;
  /** One volume call record; answer it later with `volumeReply`. */
  volumeCall(record: Uint8Array): void;
}

/** The loaded module, its exports wrapped so callers pass and get bytes. */
export interface AfterTalkWasm {
  /** Opens the station with its 6-byte MAC (0 = ok); again replaces it. */
  open(mac: Uint8Array, logLevel: number): number;
  receiveFrame(frame: Uint8Array): void;
  /** Runs ready work: ms to the next timer, 0 if work remains, -1 if idle. */
  poll(): number;
  /** Starts a request; its id (> 0) or a negative status. */
  request(record: Uint8Array): number;
  /** The response record for `id`, or null when there is none. */
  takeResponse(id: number): Uint8Array | null;
  /** Answers a volume call: 0 or a negative status. */
  volumeReply(record: Uint8Array): number;
  /** Tears down the station inside the module. */
  close?(): void;
}

// WASI errno values.
const ESUCCESS = 0;
const EBADF = 8;
const EINVAL = 28;

type Exports = Readonly<Record<string, unknown>>;

function fn0(exports: Exports, name: string): () => unknown {
  const f = exports[name];
  if (!isWasmFunction(f)) throw new Error(`aftertalk.wasm exports no function ${name}`);
  return (): unknown => Reflect.apply(f, undefined, []);
}
function fn1(exports: Exports, name: string): (a: number) => unknown {
  const f = exports[name];
  if (!isWasmFunction(f)) throw new Error(`aftertalk.wasm exports no function ${name}`);
  return (a: number): unknown => Reflect.apply(f, undefined, [a]);
}
function fn2(exports: Exports, name: string): (a: number, b: number) => unknown {
  const f = exports[name];
  if (!isWasmFunction(f)) throw new Error(`aftertalk.wasm exports no function ${name}`);
  return (a: number, b: number): unknown => Reflect.apply(f, undefined, [a, b]);
}
function num(value: unknown, name: string): number {
  if (typeof value !== "number")
    throw new Error(`aftertalk.wasm: ${name} returned ${typeof value}`);
  return value;
}

const decoder = new TextDecoder();

/** The bound memory, read afresh on every access (no growth notification). */
interface Heap {
  memory: WasmMemory | null;
}
function bytesOf(heap: Heap): Uint8Array<ArrayBuffer> {
  if (!heap.memory) throw new Error("aftertalk.wasm: memory is not bound yet");
  return new Uint8Array(heap.memory.buffer);
}
function viewOf(heap: Heap): DataView {
  if (!heap.memory) throw new Error("aftertalk.wasm: memory is not bound yet");
  return new DataView(heap.memory.buffer);
}
function copyOut(heap: Heap, ptr: number, len: number): Uint8Array {
  return bytesOf(heap).slice(ptr, ptr + len);
}

/** The cryptographic random source: the realm's `crypto`. */
function fillRandom(target: Uint8Array<ArrayBuffer>): void {
  // getRandomValues refuses more than 65536 bytes at once.
  for (let at = 0; at < target.length; at += 65536)
    crypto.getRandomValues(target.subarray(at, Math.min(target.length, at + 65536)));
}

function wasiImports(heap: Heap, callbacks: AfterTalkCallbacks): WasmImportModule {
  const unsupported = (name: string) => (): never => {
    throw new Error(`aftertalk.wasm called WASI ${name}, which the loader does not implement`);
  };
  const imports: Record<string, (...args: never[]) => unknown> = {};
  for (const entry of AFTERTALK_IMPORTS) {
    if (!entry.startsWith("wasi_snapshot_preview1.")) continue;
    const name = entry.slice("wasi_snapshot_preview1.".length);
    imports[name] = unsupported(name);
  }
  return {
    ...imports,
    clock_time_get: (id: number, _precision: bigint, out: number): number => {
      // 0 realtime, 1 monotonic (2/3 are process/thread CPU time: none here).
      let ns: bigint;
      if (id === 0) ns = BigInt(Date.now()) * 1_000_000n;
      else if (id === 1) ns = BigInt(Math.round(performance.now() * 1_000_000));
      else return EINVAL;
      viewOf(heap).setBigUint64(out, ns, true);
      return ESUCCESS;
    },
    random_get: (ptr: number, len: number): number => {
      fillRandom(bytesOf(heap).subarray(ptr, ptr + len));
      return ESUCCESS;
    },
    environ_sizes_get: (countOut: number, sizeOut: number): number => {
      const view = viewOf(heap);
      view.setUint32(countOut, 0, true);
      view.setUint32(sizeOut, 0, true);
      return ESUCCESS;
    },
    environ_get: (): number => ESUCCESS,
    args_sizes_get: (countOut: number, sizeOut: number): number => {
      const view = viewOf(heap);
      view.setUint32(countOut, 0, true);
      view.setUint32(sizeOut, 0, true);
      return ESUCCESS;
    },
    args_get: (): number => ESUCCESS,
    // stdout/stderr only: a Swift runtime failure message, before its trap.
    fd_write: (fd: number, iovs: number, iovsLen: number, written: number): number => {
      if (fd !== 1 && fd !== 2) return EBADF;
      const view = viewOf(heap);
      let total = 0;
      const parts: string[] = [];
      for (let i = 0; i < iovsLen; i++) {
        const ptr = view.getUint32(iovs + i * 8, true);
        const len = view.getUint32(iovs + i * 8 + 4, true);
        parts.push(decoder.decode(copyOut(heap, ptr, len)));
        total += len;
      }
      const text = parts.join("").replace(/\n$/, "");
      if (text) callbacks.log(fd === 2 ? 4 : 2, text);
      viewOf(heap).setUint32(written, total, true);
      return ESUCCESS;
    },
    proc_exit: (code: number): never => {
      throw new Error(`aftertalk.wasm exited with code ${String(code)}`);
    },
  };
}

/** Instantiates the module through `host` and binds its imports to
 *  `callbacks`. Each call makes an independent station. */
export async function loadAfterTalk(
  host: WasmHost,
  callbacks: AfterTalkCallbacks,
  url: URL = AFTERTALK_WASM_URL,
): Promise<AfterTalkWasm> {
  const heap: Heap = { memory: null };
  const instance = await host.instantiate(url, {
    aftertalk: {
      host_send_frame: (ptr: number, len: number): void => {
        callbacks.sendFrame(copyOut(heap, ptr, len));
      },
      host_log: (level: number, ptr: number, len: number): void => {
        callbacks.log(level, decoder.decode(copyOut(heap, ptr, len)));
      },
      host_event: (ptr: number, len: number): void => {
        callbacks.event(copyOut(heap, ptr, len));
      },
      host_volume_call: (ptr: number, len: number): void => {
        callbacks.volumeCall(copyOut(heap, ptr, len));
      },
    },
    wasi_snapshot_preview1: wasiImports(heap, callbacks),
  });
  const exports = instance.exports;
  const memory = exports.memory;
  if (!isWasmMemory(memory)) throw new Error("aftertalk.wasm exports no memory");
  heap.memory = memory;

  fn0(exports, "_initialize")();
  const alloc = fn1(exports, "at_alloc");
  const free = fn1(exports, "at_free");
  const atOpen = fn2(exports, "at_open");
  const atClose = fn0(exports, "at_close");
  const atReceive = fn2(exports, "at_receive_frame");
  const atPoll = fn0(exports, "at_poll");
  const atRequest = fn2(exports, "at_request");
  const atTake = fn1(exports, "at_take_response");
  const atReply = fn2(exports, "at_volume_reply");

  /** Copies `bytes` into a fresh module allocation, calls `f`, frees it. */
  function pass<T>(bytes: Uint8Array, f: (ptr: number, len: number) => T): T {
    const ptr = num(alloc(Math.max(1, bytes.length)), "at_alloc");
    if (ptr === 0) throw new Error(`aftertalk.wasm: at_alloc(${String(bytes.length)}) failed`);
    try {
      bytesOf(heap).set(bytes, ptr);
      return f(ptr, bytes.length);
    } finally {
      free(ptr);
    }
  }

  return {
    open(mac, logLevel) {
      if (mac.length !== 6) throw new RangeError("a station MAC is 6 bytes");
      return pass(mac, (ptr) => num(atOpen(ptr, logLevel), "at_open"));
    },
    receiveFrame(frame) {
      pass(frame, (ptr, len) => atReceive(ptr, len));
    },
    poll() {
      return num(atPoll(), "at_poll");
    },
    request(record) {
      return pass(record, (ptr, len) => num(atRequest(ptr, len), "at_request"));
    },
    takeResponse(id) {
      const ptr = num(atTake(id), "at_take_response");
      if (ptr === 0) return null;
      const length = viewOf(heap).getUint32(ptr, true);
      const record = copyOut(heap, ptr, length);
      free(ptr);
      return record;
    },
    volumeReply(record) {
      return pass(record, (ptr, len) => num(atReply(ptr, len), "at_volume_reply"));
    },
    close() {
      atClose();
    },
  };
}
