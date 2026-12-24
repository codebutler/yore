import { decodeVfsStat, decodeVfsList } from "./internal/wasi/vfs-wire.ts";
// futex.js — the lazy, live SyncVfs bridge (route B, §13.2/§13.5 of
// docs/terminal.md). A wasm32-wasi program runs in a Worker where its syscalls
// must return synchronously, but the real VFS is async. This bridges the two
// with a SharedArrayBuffer + Atomics futex:
//
//   WASI worker (sync)                     servicer (main thread, async VFS)
//   SyncVfsClient.read(path,off,len):
//     encodeRequest → SAB
//     store(TURN, SERVICER); onGo() ─────▶ worker.onmessage('go'):
//     Atomics.wait(TURN, SERVICER)           bytes = await vfs.read(...)   // async
//       … blocked, no spin …                 encodeResponse → SAB
//       wakes ◀──────────────────────────── store(TURN, WORKER); notify(TURN)
//     decodeResponse ← SAB; return           // looks synchronous to the wasm
//
// The worker NEVER awaits — it blocks on Atomics.wait — so a stock,
// uninstrumented wasm binary sees a synchronous filesystem. The main thread
// never blocks: it's woken by the worker's per-request postMessage and does
// the async VFS work on its event loop. One mechanism (the same futex) will
// also serve blocking stdin (§15) when the WASI host lands.
//
// Range-capable (read/write carry offset+length), so every transfer fits the
// SAB data region in a single round-trip — no message-level chunking. A
// payload larger than the region is rejected with EMSGSIZE (the WASI Fd layer
// reads/writes in region-sized chunks, so this never bites real programs).
//
// Pure except for the Atomics/Worker edges: the encode/decode codec is plain
// functions over views, unit-testable on a non-shared ArrayBuffer; only
// SyncVfsClient.* (Atomics.wait, worker-only) and the servicer (async VFS)
// touch the live transport. Runs headless under `bun test` (JSC has
// Workers + SharedArrayBuffer + Atomics; no COOP/COEP needed).

import { ERRNO, ERRNO_NAME, VfsError, type VfsService } from "./internal/wasi/sync-vfs.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// ── SAB layout ───────────────────────────────────────────────────────────
// Header: Int32Array control slots. Data: the bytes after the header.
const HEADER_SLOTS = 9;
export const DATA_OFFSET = HEADER_SLOTS * 4; // bytes

// I_TURN + the TURN_* values are exported so a main-side drain loop can park on
// the futex slot with Atomics.waitAsync (the Executor servicer, #660 Strategy B):
// waitAsync(ctrl, I_TURN, TURN_WORKER) resolves when the guest pthread flips the
// slot to TURN_SERVICER and notifies. The terminal drives service() off a worker
// 'go' message instead, so this is purely additive — no change to that contract.
export const I_TURN = 0; // whose turn: TURN_WORKER | TURN_SERVICER (the futex slot)
const I_OP = 1; // OP.*
const I_STATUS = 2; // 0 ok, else errno number
const I_REQ_LEN = 3; // request path byte length (in data region)
const I_RES_LEN = 4; // response payload byte length
const I_ARG_OFF = 5; // op arg: read/write offset
const I_ARG_LEN = 6; // op arg: read length / write data length / truncate size
const I_WROTE = 7; // write result: bytes written
const I_SIGNAL = 8; // pending-signal cell (#180): host stores a signo, guest polls

function control(v: { ctrl: Int32Array }, index: number): number {
  const value = v.ctrl[index];
  if (value === undefined) throw new Error(`futex control slot ${String(index)} is missing`);
  return value;
}

function byteAt(bytes: Uint8Array, index: number): number {
  const value = bytes[index];
  if (value === undefined) throw new RangeError(`futex payload byte ${String(index)} is missing`);
  return value;
}

function readI32At(bytes: Uint8Array, offset: number): number {
  return (
    byteAt(bytes, offset) |
    (byteAt(bytes, offset + 1) << 8) |
    (byteAt(bytes, offset + 2) << 16) |
    (byteAt(bytes, offset + 3) << 24)
  );
}

export const TURN_WORKER = 0;
export const TURN_SERVICER = 1;

export const OP = {
  STAT: 1,
  LIST: 2,
  READ: 3,
  WRITE: 4,
  TRUNCATE: 5,
  MKDIR: 6,
  REMOVE: 7,
  READ_STDIN: 8, // blocking read of the process's stdin (argLen = max bytes)
  SPAWN: 9, // spawn an external command (M2 yore_spawn host bridge, #91 option B)
  SPAWN_PIPELINE: 10, // spawn a pipeline of external commands (M2b, yore_spawn_pipeline)
  SPAWN_REDIRECT: 11, // spawn with file redirections (M3a, yore_spawn_redirect)
  SPAWN_CAPTURE: 12, // spawn and capture stdout into SAB data region (M3b, yore_spawn_capture)
  POLL_STDIN: 13, // non-blocking "is stdin readable right now?" (vi ESC-lookahead, #112)
  GET_WINSIZE: 14, // live tty window size, packed (cols<<16)|rows (vi TIOCGWINSZ, #119)
  FORK_RUN: 15, // run a serialized forkshell block in a fresh sh.wasm child (M6, #106 item 1)
  FORK_CAPTURE: 16, // FORK_RUN + capture the child's stdout ($(shell-code), M6)
  FORK_PIPELINE: 17, // N forkshell blocks, one per pipeline stage, host-piped (M6b)
  WRITE_STDOUT: 18, // blocking stdout write (fork children: backpressure + ^Z, #180)
  POLL_STDIN_MS: 19, // timed "does stdin become readable within N ms?" (read -t, #182)
  MOVE: 20, // rename/move src→dst within one backing (VFSFS guest rename; #660).
  //          src rides the path field, dst the data region (argLen = dst bytes).
  // ── Net bridge (#91 network utils: curl / wget / nslookup) ────────────────
  // A wasm32-wasi network program (curl.wasm, busybox wget/nslookup) calls BSD
  // sockets through its yore_net.c shim; those marshal into these ops, and the
  // main-thread net servicer drives them over the vnet lwIP stack. Socket fds
  // are chosen C-side in a high range (SOCK_FD_BASE = 500, < FD_SETSIZE — see
  // vendor/curl-wasi/wasi-compat/yore_net.c) so they never collide with the WASI
  // file-fd table; the servicer keys its stream map by that fd. Blocking
  // recv/poll AWAIT on the servicer (the worker parks in Atomics.wait) exactly
  // like OP.SPAWN — the terminal worker has no freeze watchdog, so an unbounded
  // park is fine (same as OP.READ_STDIN).
  SOCK_CONNECT: 21, // req: argOff=fd, argLen=port, data=host; resp: wrote=0 | -errno
  SOCK_SEND: 22, //    req: argOff=fd, data=bytes(reqLen); resp: wrote=count | -errno
  SOCK_RECV: 23, //    req: argOff=fd, argLen=maxlen, wrote=nonblock; resp: data=bytes, wrote=count(0=EOF) | -errno
  SOCK_CLOSE: 24, //   req: argOff=fd; resp: wrote=0
  SOCK_POLL: 25, //    req: argOff=fd, argLen=timeoutMs; resp: wrote=bitmask (1=readable, 4=closed/err)
  RESOLVE: 26, //      req: data=host; resp: data=dotted-ip(resLen) | empty, wrote=0 | -errno
  LOCAL_ADDR: 27, //   req: (none); resp: data=dotted local IP(resLen) | empty, wrote=0 | -errno.
  //                   "what's my IP" — pc's own gateway address, the identity an
  //                   app runtime's sockets originate from (MacTCP ipctlGetAddr,
  //                   winsock getsockname). No fd, no host.
  READ_TTY: 28, // controlling terminal input, independent of redirected stdin
  WRITE_TTY: 29, // controlling terminal output, independent of redirected stdout
  POLL_TTY: 30, // buffered terminal-input readiness
  SYNC: 31, // wait for the backing's pending writes to commit
  TTY_MODE: 32, // the process set its terminal's local modes (argLen = termios c_lflag)
  THROW_AWAY: 33, // move an item to the Trash, a folder with all that is in it
  MAY_REPLACE: 34, // ask the user about replacing a file; wrote = a REPLACE_ANSWERS index
};

/** What the user can say when a program is about to replace a file: `all` is
 *  meant for the rest of what the program is doing too. */
const REPLACE_ANSWERS = ["no", "yes", "all"] as const;
export type ReplaceAnswer = (typeof REPLACE_ANSWERS)[number];

/** A process's controlling terminal; inherited independently of its stdio. */
export interface TerminalIO {
  read: () => Promise<Uint8Array | null>;
  write: (bytes: Uint8Array) => void | Promise<void>;
  readable?: (ms: number) => Promise<boolean>;
}

/** Poll result bits (OP.SOCK_POLL response `wrote`). */
export const POLL_READABLE = 1;
export const POLL_CLOSED = 4;

/**
 * Abstract net error codes carried as the NEGATIVE of the SOCK_* `wrote`
 * result. yore_net.c maps each to the matching wasi-libc `errno` (which differs
 * from Linux), so callers on both sides agree by NAME, not by number. Keep in
 * sync with the `yore_neterrno` switch in vendor/curl-wasi/yore_net.c.
 */
export const NET_ERR = {
  EAGAIN: 1, // EWOULDBLOCK — nonblock recv with no data yet
  ECONNRESET: 2, // peer/relay reset the stream
  ECONNREFUSED: 3, // connect failed (unreachable / relay rejected)
  ENOTCONN: 4, // send/recv on a socket with no live stream
  ENOSYS: 5, // no net backend wired (uplink servicing absent)
  EINVAL: 6, // bad fd / arguments
} as const;

/**
 * The async net backing the servicer drives for the SOCK_* / RESOLVE ops.
 * Implemented by sdk/system/kernel/internal/wasi/net-bridge.ts over an injected vnet NetBackend;
 * headless-testable with a fake backend. Every method resolves on the main
 * thread while the worker is parked in Atomics.wait.
 */
export interface NetHandlers {
  /** connect(fd, host, port) → 0 on success, or a negative errno. */
  connect(fd: number, host: string, port: number): Promise<number>;
  /** send(fd, bytes) → byte count accepted, or a negative errno. */
  send(fd: number, bytes: Uint8Array): Promise<number>;
  /** recv(fd, maxlen, nonblock) → { bytes, status } where status is the byte
   * count (0 = graceful EOF) or a negative errno (-EWOULDBLOCK when nonblock
   * and no data yet). */
  recv(
    fd: number,
    maxlen: number,
    nonblock: boolean,
  ): Promise<{ bytes: Uint8Array; status: number }>;
  /** close(fd). */
  close(fd: number): Promise<void> | void;
  /** poll(fd, timeoutMs) → a POLL_* bitmask (0 = timed out / not ready). */
  poll(fd: number, timeoutMs: number): Promise<number>;
  /** resolve(host) → a dotted IPv4 string, or null on failure. */
  resolve(host: string): Promise<string | null>;
  /** localAddr() → pc's own dotted IPv4 (the gateway identity), or null when the
   * network is down. "What's my IP" for an app runtime (MacTCP ipctlGetAddr). */
  localAddr?(): Promise<string | null>;
}

/** Default data region: 1 MiB — comfortably larger than any single fd_read
 * chunk a WASI program issues. */
const DEFAULT_DATA_BYTES = 1024 * 1024;

/**
 * Raise a signal on a shell process (#180 trap delivery): store the signo in
 * the SAB's pending-signal cell. The guest polls it (yore.poll_signal — a plain
 * shared-memory read, NO futex round) at evaltree/cmdloop boundaries and
 * feeds ash's own signal_handler, so traps run and untrapped SIGINT aborts
 * the in-flight command. Callable from the main thread at ANY time — this is
 * the one slot written outside the turn-taking protocol (a lone Atomics.store
 * into a cell only ever exchanged whole, so no torn state).
 * @param {SharedArrayBuffer} sab
 * @param {number} signo
 */
export function raiseSignal(sab: SharedArrayBuffer, signo: number) {
  Atomics.store(viewsOf(sab).ctrl, I_SIGNAL, signo | 0);
}

/** Allocate the shared buffer the worker and servicer both map. */
export function createSab(dataBytes = DEFAULT_DATA_BYTES) {
  return new SharedArrayBuffer(DATA_OFFSET + dataBytes);
}

/** Map a (shared or plain) ArrayBuffer to the header + data views. `byteOffset`
 * + `byteLength` carve a ring out of a LARGER buffer — used when the ring lives
 * inside a guest's shared wasm heap (Executor's `/mac` bridge, #660 Strategy B:
 * the whole `wasmMemory` is the SharedArrayBuffer, and the ring is a fixed
 * region at `_pc_vfs_ring()`), rather than a standalone `createSab`. Defaults
 * reproduce the whole-buffer mapping the terminal uses. `byteOffset` must be
 * 4-aligned (Int32Array). */
export function viewsOf(
  buffer: SharedArrayBuffer | ArrayBuffer,
  byteOffset = 0,
  byteLength = buffer.byteLength - byteOffset,
) {
  return {
    ctrl: new Int32Array(buffer, byteOffset, HEADER_SLOTS),
    data: new Uint8Array(buffer, byteOffset + DATA_OFFSET, byteLength - DATA_OFFSET),
    capacity: byteLength - DATA_OFFSET,
  };
}

// ── Pure codec ─────────────────────────────────────────────────────────────

/**
 * Write a request into the SAB. Throws EMSGSIZE if path+data exceed capacity.
 * @param {ReturnType<typeof viewsOf>} v
 * @param {number} op
 * @param {{ path?: string, offset?: number, argLen?: number, data?: Uint8Array|null }} args
 */
export function encodeRequest(
  v: ReturnType<typeof viewsOf>,
  op: number,
  {
    path = "",
    offset = 0,
    argLen = 0,
    data = null,
  }: { path?: string; offset?: number; argLen?: number; data?: Uint8Array | null } = {},
) {
  const pathBytes = enc.encode(path);
  const writeLen = data ? data.length : 0;
  if (pathBytes.length + writeLen > v.capacity) throw new VfsError("EMSGSIZE", path);
  v.data.set(pathBytes, 0);
  if (data) v.data.set(data, pathBytes.length);
  v.ctrl[I_OP] = op;
  v.ctrl[I_REQ_LEN] = pathBytes.length;
  v.ctrl[I_ARG_OFF] = offset | 0;
  v.ctrl[I_ARG_LEN] = argLen | 0;
  return v;
}

/** Read a request back out. `writeData` is only present for WRITE. */
export function decodeRequest(v: ReturnType<typeof viewsOf>) {
  const op = control(v, I_OP);
  const reqLen = control(v, I_REQ_LEN);
  const offset = control(v, I_ARG_OFF);
  const argLen = control(v, I_ARG_LEN);
  // .slice (copy) not .subarray: TextDecoder rejects a SharedArrayBuffer-
  // backed view in browsers.
  const path = dec.decode(v.data.slice(0, reqLen));
  const writeData = op === OP.WRITE ? v.data.slice(reqLen, reqLen + argLen) : null;
  return { op, path, offset, argLen, writeData };
}

/**
 * Write a response into the SAB. `bytes` over capacity downgrades to EMSGSIZE.
 * @param {ReturnType<typeof viewsOf>} v
 * @param {{ status?: number, bytes?: Uint8Array|null, wrote?: number }} result
 */
export function encodeResponse(
  v: ReturnType<typeof viewsOf>,
  {
    status = 0,
    bytes = null,
    wrote = 0,
  }: { status?: number; bytes?: Uint8Array | null; wrote?: number } = {},
) {
  if (bytes && bytes.length > v.capacity) {
    v.ctrl[I_STATUS] = ERRNO.EMSGSIZE;
    v.ctrl[I_RES_LEN] = 0;
    v.ctrl[I_WROTE] = 0;
    return v;
  }
  v.ctrl[I_STATUS] = status;
  v.ctrl[I_RES_LEN] = bytes ? bytes.length : 0;
  v.ctrl[I_WROTE] = wrote | 0;
  if (bytes) v.data.set(bytes, 0);
  return v;
}

/** Read a response back out: { status, bytes, wrote }. */
export function decodeResponse(v: ReturnType<typeof viewsOf>) {
  return {
    status: control(v, I_STATUS),
    bytes: v.data.slice(0, control(v, I_RES_LEN)),
    wrote: control(v, I_WROTE),
  };
}

// ── OP.SPAWN codec (pure, no Atomics) ───────────────────────────────────────
// The argbuf is a leading NUL-terminated cwd (#143) followed by a NUL-separated
// list of argv strings (exactly the layout yore_spawn.c produces: the cwd, then
// argc NUL-terminated strings packed end-to-end). We can't use
// encodeRequest/decodeRequest for this because the argbuf may contain embedded
// NULs (TextEncoder would silently truncate on the first one).

/**
 * Write a SPAWN request into the SAB. `argbufBytes` is the raw NUL-separated
 * argv buffer produced by yore_spawn.c; `argc` is the number of strings in it.
 * @param {ReturnType<typeof viewsOf>} v
 * @param {Uint8Array} argbufBytes
 * @param {number} argc
 */
export function encodeSpawn(v: ReturnType<typeof viewsOf>, argbufBytes: Uint8Array, argc: number) {
  if (argbufBytes.length > v.capacity) throw new VfsError("EMSGSIZE", "<spawn>");
  v.data.set(argbufBytes, 0);
  v.ctrl[I_OP] = OP.SPAWN;
  v.ctrl[I_REQ_LEN] = argbufBytes.length;
  v.ctrl[I_ARG_LEN] = argc;
  return v;
}

/**
 * Decode a SPAWN request: returns `{ argv: string[], cwd: string }`.
 * Reads the leading NUL-terminated cwd (#143), then splits the NUL-separated
 * argbuf back into individual argv strings.
 * @param {ReturnType<typeof viewsOf>} v
 * @returns {{ argv: string[], cwd: string }}
 */
export function decodeSpawn(v: ReturnType<typeof viewsOf>): { argv: string[]; cwd: string } {
  const reqLen = control(v, I_REQ_LEN);
  const argc = control(v, I_ARG_LEN);
  const raw = v.data.slice(0, reqLen); // copy out of the SAB (SharedArrayBuffer → plain)
  // Leading field: ash's cwd (#143) — first NUL-terminated string.
  let cend = 0;
  while (cend < raw.length && raw[cend] !== 0) cend++;
  const cwd = dec.decode(raw.slice(0, cend));
  const argv = [];
  let start = cend + 1;
  for (let i = start; i < raw.length; i++) {
    if (raw[i] === 0) {
      argv.push(dec.decode(raw.slice(start, i)));
      start = i + 1;
      if (argv.length >= argc) break;
    }
  }
  return { argv, cwd };
}

/**
 * Write the SPAWN result (exit code) into the response fields.
 * @param {ReturnType<typeof viewsOf>} v
 * @param {number} exitCode  0..255
 */
export function encodeSpawnResult(v: ReturnType<typeof viewsOf>, exitCode: number) {
  v.ctrl[I_STATUS] = 0; // request succeeded (the exit code is the payload)
  v.ctrl[I_WROTE] = exitCode; // exit code in I_WROTE (I_STATUS 0 = ok)
  v.ctrl[I_RES_LEN] = 0;
  return v;
}

/** Read the SPAWN result: exit code from I_WROTE (I_STATUS must be 0). */
export function decodeSpawnResult(v: ReturnType<typeof viewsOf>) {
  return control(v, I_WROTE); // exit code
}

// ── OP.SPAWN_PIPELINE codec (pure, no Atomics) ──────────────────────────────
// The pipeline buffer layout (produced by yore_spawn_pipeline in yore_spawn.c):
//   [NUL-terminated cwd]  (#143)
//   [int32 nstages LE]
//   for each stage:
//     [int32 argc LE] [NUL-terminated arg0] [NUL-terminated arg1] ...
// We write this buffer verbatim into the SAB data region and use I_REQ_LEN
// for the total buffer byte length, I_ARG_LEN for nstages.

/**
 * Write a SPAWN_PIPELINE request into the SAB. `pipelineBuf` is the raw
 * pipeline buffer produced by yore_spawn_pipeline in yore_spawn.c; `nstages` is
 * the stage count (redundant with the buf header, kept in I_ARG_LEN for fast
 * retrieval).
 * @param {ReturnType<typeof viewsOf>} v
 * @param {Uint8Array} pipelineBuf
 * @param {number} nstages
 */
export function encodeSpawnPipeline(
  v: ReturnType<typeof viewsOf>,
  pipelineBuf: Uint8Array,
  nstages: number,
) {
  if (pipelineBuf.length > v.capacity) throw new VfsError("EMSGSIZE", "<spawn_pipeline>");
  v.data.set(pipelineBuf, 0);
  v.ctrl[I_OP] = OP.SPAWN_PIPELINE;
  v.ctrl[I_REQ_LEN] = pipelineBuf.length;
  v.ctrl[I_ARG_LEN] = nstages;
  return v;
}

/**
 * Decode a SPAWN_PIPELINE request: returns `{ stages: string[][], cwd: string }`.
 * @param {ReturnType<typeof viewsOf>} v
 * @returns {{ stages: string[][], cwd: string }}
 */
export function decodeSpawnPipeline(v: ReturnType<typeof viewsOf>): {
  stages: string[][];
  cwd: string;
} {
  const reqLen = control(v, I_REQ_LEN);
  const raw = v.data.slice(0, reqLen); // copy out of SAB (SharedArrayBuffer → plain)
  // Leading field: ash's cwd (#143).
  let off = 0;
  while (off < raw.length && raw[off] !== 0) off++;
  const cwd = dec.decode(raw.slice(0, off));
  off += 1; // skip the cwd NUL

  function readI32() {
    const val = readI32At(raw, off);
    off += 4;
    return val;
  }

  const nstages = readI32();
  const stages = [];
  for (let s = 0; s < nstages; s++) {
    const argc = readI32();
    const argv = [];
    for (let i = 0; i < argc; i++) {
      let end = off;
      while (end < raw.length && raw[end] !== 0) end++;
      argv.push(dec.decode(raw.slice(off, end)));
      off = end + 1;
    }
    stages.push(argv);
  }
  return { stages, cwd };
}

// ── OP.SPAWN_REDIRECT codec (pure, no Atomics) ──────────────────────────────
// Buffer layout (produced by yore_spawn_redirect in yore_spawn.c):
//   [NUL-terminated cwd]  (#143)
//   [argc: i32 LE][nredirs: i32 LE]
//   [NUL-terminated argv strings...]
//   for each redirect:
//     [fd: i32 LE][op: i32 LE][NUL-terminated path]
// op values: 0 = truncate write (>), 1 = append (>>), 2 = read (<)
// We store the full buffer verbatim in the SAB data region.
// I_REQ_LEN = total buffer length; I_ARG_LEN = argc; I_ARG_OFF = nredirs.

/**
 * Write a SPAWN_REDIRECT request into the SAB.
 * @param {ReturnType<typeof viewsOf>} v
 * @param {Uint8Array} buf  raw buffer from yore_spawn_redirect in yore_spawn.c
 * @param {number} argc
 * @param {number} nredirs
 */
export function encodeSpawnRedirect(
  v: ReturnType<typeof viewsOf>,
  buf: Uint8Array,
  argc: number,
  nredirs: number,
) {
  if (buf.length > v.capacity) throw new VfsError("EMSGSIZE", "<spawn_redirect>");
  v.data.set(buf, 0);
  v.ctrl[I_OP] = OP.SPAWN_REDIRECT;
  v.ctrl[I_REQ_LEN] = buf.length;
  v.ctrl[I_ARG_LEN] = argc;
  v.ctrl[I_ARG_OFF] = nredirs;
  return v;
}

/**
 * Decode a SPAWN_REDIRECT request.
 * Returns { argv: string[], redirs: Array<{fd, op, path}>, cwd: string }.
 * @param {ReturnType<typeof viewsOf>} v
 */
export function decodeSpawnRedirect(v: ReturnType<typeof viewsOf>) {
  const bufLen = control(v, I_REQ_LEN);
  const argc = control(v, I_ARG_LEN);
  const nredirs = control(v, I_ARG_OFF);
  const raw = v.data.slice(0, bufLen); // copy out of SAB
  // Leading field: ash's cwd (#143).
  let cend = 0;
  while (cend < raw.length && raw[cend] !== 0) cend++;
  const cwd = dec.decode(raw.slice(0, cend));
  let off = cend + 1 + 8; // skip cwd NUL + [argc i32][nredirs i32] header

  // parse argv strings
  const argv = [];
  for (let i = 0; i < argc; i++) {
    let end = off;
    while (end < raw.length && raw[end] !== 0) end++;
    argv.push(dec.decode(raw.slice(off, end)));
    off = end + 1;
  }

  // parse redirect specs
  const redirs = [];
  for (let r = 0; r < nredirs; r++) {
    if (off + 8 >= raw.length) break;
    const fd = readI32At(raw, off);
    const op = readI32At(raw, off + 4);
    off += 8;
    let end = off;
    while (end < raw.length && raw[end] !== 0) end++;
    const path = dec.decode(raw.slice(off, end));
    off = end + 1;
    redirs.push({ fd, op, path });
  }

  return { argv, redirs, cwd };
}

// ── OP.SPAWN_CAPTURE codec (pure, no Atomics) ────────────────────────────────
// SPAWN_CAPTURE request: same as SPAWN (NUL-separated argv in data region,
// I_REQ_LEN = buf len, I_ARG_LEN = argc).
// SPAWN_CAPTURE response: captured stdout goes into data[0..wrote-1],
// I_WROTE = bytes captured, I_STATUS = 0. If I_STATUS != 0, host failed.

/**
 * Write a SPAWN_CAPTURE request into the SAB.
 * @param {ReturnType<typeof viewsOf>} v
 * @param {Uint8Array} argbufBytes  NUL-separated argv
 * @param {number} argc
 */
export function encodeSpawnCapture(
  v: ReturnType<typeof viewsOf>,
  argbufBytes: Uint8Array,
  argc: number,
) {
  if (argbufBytes.length > v.capacity) throw new VfsError("EMSGSIZE", "<spawn_capture>");
  v.data.set(argbufBytes, 0);
  v.ctrl[I_OP] = OP.SPAWN_CAPTURE;
  v.ctrl[I_REQ_LEN] = argbufBytes.length;
  v.ctrl[I_ARG_LEN] = argc;
  return v;
}

/**
 * Decode a SPAWN_CAPTURE request: same shape as decodeSpawn.
 * @param {ReturnType<typeof viewsOf>} v
 * @returns {{ argv: string[], cwd: string }}
 */
export function decodeSpawnCapture(v: ReturnType<typeof viewsOf>): { argv: string[]; cwd: string } {
  return decodeSpawn(v); // same layout (leading cwd + NUL-separated argv)
}

/**
 * Write a SPAWN_CAPTURE response: captured stdout in data region.
 * @param {ReturnType<typeof viewsOf>} v
 * @param {Uint8Array | null} captured  stdout bytes (null on error)
 */
export function encodeSpawnCaptureResult(
  v: ReturnType<typeof viewsOf>,
  captured: Uint8Array | null,
) {
  if (!captured) {
    v.ctrl[I_STATUS] = 1; // error: command not found or runner error
    v.ctrl[I_WROTE] = 0;
    v.ctrl[I_RES_LEN] = 0;
    return v;
  }
  const toWrite = captured.length > v.capacity ? v.capacity : captured.length;
  v.data.set(captured.subarray(0, toWrite), 0);
  v.ctrl[I_STATUS] = 0;
  v.ctrl[I_WROTE] = toWrite;
  v.ctrl[I_RES_LEN] = toWrite;
  return v;
}

// ── OP.FORK_RUN / OP.FORK_CAPTURE codec (pure, no Atomics) ──────────────────
// The forkshell block (M6, #106 item 1) is an opaque byte blob produced by
// ash's forkshell_prepare(): serialized shell state + the parse-tree node to
// run + a relocation bitmap. The host never parses it — it hands the bytes to
// a fresh sh.wasm child ("sh --fs"), which fetches them via yore.fork_block and
// relocates/installs the state itself. I_REQ_LEN carries the block length;
// I_ARG_OFF carries the bg flag (FORK_RUN only).

/**
 * Write a FORK_RUN / FORK_CAPTURE request into the SAB.
 * @param {ReturnType<typeof viewsOf>} v
 * @param {number} op  OP.FORK_RUN | OP.FORK_CAPTURE
 * @param {Uint8Array} blockBytes  the serialized forkshell block
 * @param {number} bg  1 = background (don't wait), 0 = foreground
 */
export function encodeFork(
  v: ReturnType<typeof viewsOf>,
  op: number,
  blockBytes: Uint8Array,
  bg: number = 0,
) {
  if (blockBytes.length > v.capacity) throw new VfsError("EMSGSIZE", "<fork>");
  v.data.set(blockBytes, 0);
  v.ctrl[I_OP] = op;
  v.ctrl[I_REQ_LEN] = blockBytes.length;
  v.ctrl[I_ARG_OFF] = bg;
  v.ctrl[I_ARG_LEN] = 0;
  return v;
}

/**
 * Decode a FORK_RUN / FORK_CAPTURE request.
 * @param {ReturnType<typeof viewsOf>} v
 * @returns {{ block: Uint8Array, bg: number }}
 */
export function decodeFork(v: ReturnType<typeof viewsOf>): { block: Uint8Array; bg: number } {
  return {
    block: v.data.slice(0, control(v, I_REQ_LEN)), // copy out of the SAB
    bg: control(v, I_ARG_OFF),
  };
}

/**
 * Write a FORK_CAPTURE response: captured stdout in the data region, the
 * child's exit status in I_ARG_LEN (I_WROTE carries the byte count, like
 * SPAWN_CAPTURE).
 * @param {ReturnType<typeof viewsOf>} v
 * @param {{ captured: Uint8Array, status: number } | null} result  null on error
 */
export function encodeForkCaptureResult(
  v: ReturnType<typeof viewsOf>,
  result: { captured: Uint8Array; status: number } | null,
) {
  if (!result) {
    v.ctrl[I_STATUS] = 1;
    v.ctrl[I_WROTE] = 0;
    v.ctrl[I_RES_LEN] = 0;
    return v;
  }
  const toWrite = result.captured.length > v.capacity ? v.capacity : result.captured.length;
  v.data.set(result.captured.subarray(0, toWrite), 0);
  v.ctrl[I_STATUS] = 0;
  v.ctrl[I_WROTE] = toWrite;
  v.ctrl[I_RES_LEN] = toWrite;
  v.ctrl[I_ARG_LEN] = result.status & 0xff;
  return v;
}

/**
 * Decode a FORK_PIPELINE request. The buffer (built by forkshell_pipeline in
 * ash) is [i32 nstages LE][per stage: i32 len LE, block bytes]; bg rides in
 * I_ARG_OFF like FORK_RUN.
 * @param {ReturnType<typeof viewsOf>} v
 * @returns {{ blocks: Uint8Array[], bg: number }}
 */
export function decodeForkPipeline(v: ReturnType<typeof viewsOf>): {
  blocks: Uint8Array[];
  bg: number;
} {
  const raw = v.data.slice(0, control(v, I_REQ_LEN)); // copy out of the SAB
  let off = 0;
  const readI32 = () => {
    const val = readI32At(raw, off);
    off += 4;
    return val;
  };
  const nstages = readI32();
  const blocks = [];
  for (let i = 0; i < nstages; i++) {
    const len = readI32();
    blocks.push(raw.slice(off, off + len));
    off += len;
  }
  return { blocks, bg: control(v, I_ARG_OFF) };
}

// ── Worker side: the synchronous SyncVfs client ─────────────────────────────

/**
 * SyncVfsClient — a SyncVfs whose every method blocks the worker on
 * Atomics.wait while the main-thread servicer fulfils it. Construct inside the
 * Worker. `onGo` posts the per-request wake-up to the servicer (postMessage).
 */
export class SyncVfsClient {
  _v: ReturnType<typeof viewsOf>;
  _onGo: () => void;

  /** @param {SharedArrayBuffer} sab @param {{ onGo: () => void }} opts */
  constructor(sab: SharedArrayBuffer, { onGo }: { onGo: () => void }) {
    this._v = viewsOf(sab);
    this._onGo = onGo;
  }

  get capacity() {
    return this._v.capacity;
  }

  /** The last round as this side saw it: how many wakes came before the
   *  servicer's answer, and the reply. For a debug trace to print when a
   *  reply does not decode. */
  lastRound: { op: number; earlyWakes: number; status: number; bytes: Uint8Array } | null = null;

  /** Parks until the servicer hands the turn back, and returns how many wakes
   *  came before it did. `Atomics.wait` returns on any notify of the slot, and
   *  on iOS it returned "ok" with the turn still the servicer's; reading the
   *  reply then reads this side's own request (Executor's System Folder stat
   *  parsed "/home/web_user/…" as JSON, and the guest crashed or lost its
   *  System file). So the turn, not the wake, says the reply is there. */
  _awaitServicer(): number {
    let early = -1;
    do {
      Atomics.wait(this._v.ctrl, I_TURN, TURN_SERVICER);
      early++;
    } while (Atomics.load(this._v.ctrl, I_TURN) === TURN_SERVICER);
    return early;
  }

  /** One synchronous request/response round-trip. */
  _round(
    op: number,
    args: { path?: string; offset?: number; argLen?: number; data?: Uint8Array | null },
    path: string,
  ) {
    encodeRequest(this._v, op, args);
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    const earlyWakes = this._awaitServicer();
    const res = decodeResponse(this._v);
    this.lastRound = { op, earlyWakes, status: res.status, bytes: res.bytes };
    if (res.status !== 0) {
      throw new VfsError((ERRNO_NAME[res.status] as keyof typeof ERRNO | undefined) ?? "EIO", path);
    }
    return res;
  }

  stat(path: string): { type: "file" | "dir"; size: number; modifiedAt?: number } | null {
    const { bytes } = this._round(OP.STAT, { path }, path);
    return decodeVfsStat(bytes);
  }
  sync() {
    this._round(OP.SYNC, {}, "");
  }

  list(path: string): Array<{ name: string; type: "file" | "dir" }> {
    const { bytes } = this._round(OP.LIST, { path }, path);
    return decodeVfsList(bytes);
  }

  read(path: string, offset = 0, length = Infinity) {
    const want = Math.min(length === Infinity ? this.capacity : length, this.capacity);
    const { bytes } = this._round(OP.READ, { path, offset, argLen: want }, path);
    return bytes;
  }

  /** Writes all of `bytes` at `offset`, in as many rounds as it takes: each
   *  round carries the path and a slice of the data in the same region. */
  write(path: string, offset: number, bytes: Uint8Array) {
    const room = this.capacity - enc.encode(path).length;
    if (room < 1) throw new VfsError("EMSGSIZE", path);
    if (bytes.length <= room)
      return this._round(OP.WRITE, { path, offset, argLen: bytes.length, data: bytes }, path).wrote;
    let wrote = 0;
    for (let at = 0; at < bytes.length; at += room) {
      const data = bytes.subarray(at, Math.min(at + room, bytes.length));
      wrote += this._round(
        OP.WRITE,
        { path, offset: offset + at, argLen: data.length, data },
        path,
      ).wrote;
    }
    return wrote;
  }

  truncate(path: string, size: number) {
    this._round(OP.TRUNCATE, { path, argLen: size }, path);
  }

  mkdir(path: string) {
    this._round(OP.MKDIR, { path }, path);
  }

  remove(path: string) {
    this._round(OP.REMOVE, { path }, path);
  }

  /** Rename/move `src`→`dst` (both mount-relative). src rides the path field,
   * dst the data region. Used by the VFSFS backend's node_ops.rename (#660). */
  move(src: string, dst: string) {
    const dstBytes = enc.encode(dst);
    this._round(OP.MOVE, { path: src, argLen: dstBytes.length, data: dstBytes }, src);
  }

  /** Moves an item to the Trash. False where there is none for it. */
  throwAway(path: string): boolean {
    try {
      this._round(OP.THROW_AWAY, { path }, path);
      return true;
    } catch (error) {
      if (error instanceof VfsError && (error.code === "EXDEV" || error.code === "ENOSYS"))
        return false;
      throw error;
    }
  }

  /** Waits for the user's answer. */
  mayReplace(path: string): ReplaceAnswer {
    return REPLACE_ANSWERS[this._round(OP.MAY_REPLACE, { path }, path).wrote] ?? "no";
  }

  /** Blocking read of up to `size` bytes from the process's stdin. Returns an
   * empty Uint8Array at EOF. */
  readStdin(size: number) {
    const want = Math.min(size, this.capacity);
    const { bytes } = this._round(OP.READ_STDIN, { argLen: want }, "<stdin>");
    return bytes;
  }

  readTty(size: number): Uint8Array {
    return this._round(OP.READ_TTY, { argLen: Math.min(size, this.capacity) }, "/dev/tty").bytes;
  }
  writeTty(bytes: Uint8Array): number {
    const data = bytes.subarray(0, this.capacity);
    return this._round(OP.WRITE_TTY, { argLen: data.length, data }, "/dev/tty").wrote;
  }
  pollTty(ms = 0): number {
    return this._round(OP.POLL_TTY, { argLen: ms }, "/dev/tty").wrote;
  }

  /**
   * Non-blocking poll of stdin readability — does NOT consume. Returns 1 if a
   * byte is buffered (or EOF reached), else 0. vi's poll() shim calls this for
   * its ESC-vs-escape-sequence lookahead: with atomic raw delivery the rest of
   * an arrow's ESC [ A is already buffered after the ESC read, so the host can
   * answer truthfully instead of guessing from the poll timeout (#112).
   * @returns {number} 1 | 0
   */
  pollStdin(): number {
    encodeRequest(this._v, OP.POLL_STDIN, { argLen: 0 });
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    return decodeResponse(this._v).wrote;
  }

  /**
   * Live tty window size. vi's ioctl(TIOCGWINSZ) shim calls this so its
   * FEATURE_VI_WIN_RESIZE re-query (run by refresh() after every key) sees the
   * CURRENT terminal size, not the launch-time COLUMNS/LINES env (#119).
   * @returns {number} packed (cols << 16) | rows, or 0 when the host has no
   *   winsize (non-tty spawn) — the C side then falls back to the env.
   */
  getWinsize(): number {
    encodeRequest(this._v, OP.GET_WINSIZE, { argLen: 0 });
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    return decodeResponse(this._v).wrote;
  }

  /**
   * The process set its controlling terminal's local modes (tcsetattr): ash's
   * line editor clears ICANON/ECHO/ISIG for its prompt and restores them
   * before a command runs (§23.14 of docs/terminal.md).
   * @param lflag the termios c_lflag the process set
   */
  setTtyMode(lflag: number): void {
    encodeRequest(this._v, OP.TTY_MODE, { argLen: lflag });
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
  }

  /**
   * Timed stdin-readability wait (#182 item 3, `read -t N`): blocks up to
   * `ms` milliseconds for the process's stdin to become readable. Returns
   * 1 (readable / EOF) or 0 (timed out). ms=0 is an immediate probe.
   * @param {number} ms
   * @returns {number} 1 | 0
   */
  pollStdinMs(ms: number): number {
    encodeRequest(this._v, OP.POLL_STDIN_MS, { argLen: ms });
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    return decodeResponse(this._v).wrote;
  }

  /**
   * Blocking spawn: write the argbuf + argc into the SAB, hand off to the
   * servicer, wait for the exit code. Called from the yore.spawn wasm import in
   * the sh-worker (M2 #91 option B). Returns the exit code (0..255).
   * @param {Uint8Array} argbufBytes  NUL-separated argv from yore_spawn.c
   * @param {number} argc
   * @returns {number} exit code
   */
  spawn(argbufBytes: Uint8Array, argc: number): number {
    encodeSpawn(this._v, argbufBytes, argc);
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    const res = decodeResponse(this._v);
    if (res.status !== 0) {
      // Servicer reported an error (e.g. runner unavailable); treat as command-not-found
      return 127;
    }
    return decodeSpawnResult(this._v);
  }

  /**
   * Blocking spawn_pipeline: write the raw pipeline buffer into the SAB, hand
   * off to the servicer, wait for the exit code of the last stage. Called from
   * the yore.spawn_pipeline wasm import in sh-worker (M2b). Returns exit code.
   * @param {Uint8Array} pipelineBuf  raw pipeline buffer from yore_spawn_pipeline.c
   * @param {number} nstages
   * @returns {number} exit code (of last stage)
   */
  spawnPipeline(pipelineBuf: Uint8Array, nstages: number): number {
    encodeSpawnPipeline(this._v, pipelineBuf, nstages);
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    const res = decodeResponse(this._v);
    if (res.status !== 0) {
      return 127;
    }
    return decodeSpawnResult(this._v);
  }

  /**
   * Blocking spawn_redirect: write the redirect buffer + argc + nredirs into
   * the SAB, wait for the exit code. Called from the yore.spawn_redirect wasm
   * import in sh-worker (M3a). Returns exit code.
   * @param {Uint8Array} buf  raw buffer from yore_spawn_redirect in yore_spawn.c
   * @param {number} argc
   * @param {number} nredirs
   * @returns {number} exit code
   */
  spawnRedirect(buf: Uint8Array, argc: number, nredirs: number): number {
    encodeSpawnRedirect(this._v, buf, argc, nredirs);
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    const res = decodeResponse(this._v);
    if (res.status !== 0) return 127;
    return decodeSpawnResult(this._v);
  }

  /**
   * Blocking spawn_capture: write the argv buffer into the SAB, wait for the
   * host to run the command and write captured stdout back. Returns the number
   * of bytes written to the SAB data region (>= 0) or -1 on error (e.g. the
   * command was not found in the applet runner).
   * @param {Uint8Array} argbufBytes  NUL-separated argv from yore_spawn.c
   * @param {number} argc
   * @returns {{ capturedBytes: number, dataView: Uint8Array } | { error: true }}
   */
  spawnCapture(
    argbufBytes: Uint8Array,
    argc: number,
  ): { capturedBytes: number; dataView: Uint8Array } | { error: true } {
    encodeSpawnCapture(this._v, argbufBytes, argc);
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    if (control(this._v, I_STATUS) !== 0) return { error: true };
    const capturedBytes = control(this._v, I_WROTE);
    // Return a view into the SAB data region (caller must copy immediately
    // before the next SAB round-trip overwrites data[]).
    const dataView = this._v.data.slice(0, capturedBytes);
    return { capturedBytes, dataView };
  }

  /**
   * Non-blocking probe of the pending-signal cell (#180). consume=1 clears it
   * (the evaltree/cmdloop dispatch sites), consume=0 peeks (the read
   * builtin's poll shim, which must leave the signal for the dispatcher).
   * @param {number} consume
   * @returns {number} pending signo, or 0
   */
  pollSignal(consume: number): number {
    return consume
      ? Atomics.exchange(this._v.ctrl, I_SIGNAL, 0)
      : Atomics.load(this._v.ctrl, I_SIGNAL);
  }

  /**
   * Blocking stdout write (#180): the servicer end controls when this
   * completes, so a suspended job parks at its next write (and a fast
   * producer can't outrun its consumer). Returns bytes written.
   * @param {Uint8Array} bytes
   * @returns {number}
   */
  writeStdout(bytes: Uint8Array): number {
    if (bytes.length > this.capacity) bytes = bytes.subarray(0, this.capacity);
    this._v.data.set(bytes, 0);
    this._v.ctrl[I_OP] = OP.WRITE_STDOUT;
    this._v.ctrl[I_REQ_LEN] = bytes.length;
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    return decodeResponse(this._v).wrote;
  }

  /**
   * Blocking fork_run (M6, #106 item 1): hand a serialized forkshell block to
   * the host, which runs it in a fresh sh.wasm child. Foreground waits for
   * the child's exit status; bg=1 returns 0 immediately. -1 on host error.
   * @param {Uint8Array} blockBytes
   * @param {number} bg
   * @returns {number} exit code, or -1 on error
   */
  forkRun(blockBytes: Uint8Array, bg: number): number {
    encodeFork(this._v, OP.FORK_RUN, blockBytes, bg);
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    const res = decodeResponse(this._v);
    if (res.status !== 0) return -1;
    return decodeSpawnResult(this._v);
  }

  /**
   * Blocking fork_capture (M6): like forkRun but the host captures the
   * child's stdout into the SAB data region and reports its exit status.
   * @param {Uint8Array} blockBytes
   * @returns {{ capturedBytes: number, dataView: Uint8Array, status: number } | { error: true }}
   */
  forkCapture(
    blockBytes: Uint8Array,
  ): { capturedBytes: number; dataView: Uint8Array; status: number } | { error: true } {
    encodeFork(this._v, OP.FORK_CAPTURE, blockBytes, 0);
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    if (control(this._v, I_STATUS) !== 0) return { error: true };
    const capturedBytes = control(this._v, I_WROTE);
    return {
      capturedBytes,
      dataView: this._v.data.slice(0, capturedBytes),
      status: control(this._v, I_ARG_LEN),
    };
  }

  /**
   * Blocking fork_pipeline (M6b): N serialized stage blocks; the host runs
   * each in its own child shell joined by pipe queues. Returns the last
   * stage's exit code, or -1 on error.
   * @param {Uint8Array} buf  [i32 nstages][i32 len, block]* from ash
   * @param {number} bg
   * @returns {number}
   */
  forkPipeline(buf: Uint8Array, bg: number): number {
    encodeFork(this._v, OP.FORK_PIPELINE, buf, bg);
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
    const res = decodeResponse(this._v);
    if (res.status !== 0) return -1;
    return decodeSpawnResult(this._v);
  }

  // ── Net bridge (SOCK_* / RESOLVE) ─────────────────────────────────────────
  // One blocking round per call, the same park-on-Atomics.wait shape as spawn.
  // These are driven by the yore.sock_* imports in the WASI worker (which read
  // buffers out of wasm memory) → the C-side yore_net.c shim → curl/wget/nslookup.

  private _netRound(): void {
    Atomics.store(this._v.ctrl, I_TURN, TURN_SERVICER);
    this._onGo();
    this._awaitServicer();
  }

  /** connect(fd, host, port) → 0 on success, or a negative errno. */
  sockConnect(fd: number, host: string, port: number): number {
    encodeRequest(this._v, OP.SOCK_CONNECT, { path: host, offset: fd, argLen: port });
    this._netRound();
    return control(this._v, I_WROTE);
  }

  /** send(fd, bytes) → byte count accepted, or a negative errno. Bytes over
   * the SAB capacity are sent in a single truncated chunk (the C send loop
   * resends the tail — the returned count is what the guest advances by). */
  sockSend(fd: number, bytes: Uint8Array): number {
    const n = Math.min(bytes.length, this.capacity);
    encodeRequest(this._v, OP.SOCK_SEND, {
      offset: fd,
      argLen: n,
      data: n === bytes.length ? bytes : bytes.subarray(0, n),
    });
    this._netRound();
    return control(this._v, I_WROTE);
  }

  /** recv(fd, maxlen, nonblock) → { status, bytes }. status is the byte count
   * (0 = graceful EOF) or a negative errno (-EWOULDBLOCK when nonblock and no
   * data is buffered). */
  sockRecv(fd: number, maxlen: number, nonblock: boolean): { status: number; bytes: Uint8Array } {
    const want = Math.min(maxlen, this.capacity);
    encodeRequest(this._v, OP.SOCK_RECV, { offset: fd, argLen: want });
    // nonblock rides I_WROTE on the REQUEST (free until the response writes it).
    this._v.ctrl[I_WROTE] = nonblock ? 1 : 0;
    this._netRound();
    const status = control(this._v, I_WROTE);
    if (status <= 0) return { status, bytes: new Uint8Array(0) };
    return { status, bytes: this._v.data.slice(0, control(this._v, I_RES_LEN)) };
  }

  /** close(fd). */
  sockClose(fd: number): void {
    encodeRequest(this._v, OP.SOCK_CLOSE, { offset: fd });
    this._netRound();
  }

  /** poll(fd, timeoutMs) → a POLL_* bitmask (0 = timed out / not ready). */
  sockPoll(fd: number, timeoutMs: number): number {
    encodeRequest(this._v, OP.SOCK_POLL, { offset: fd, argLen: timeoutMs });
    this._netRound();
    return control(this._v, I_WROTE);
  }

  /** resolve(host) → a dotted IPv4 string, or "" on failure. */
  resolve(host: string): string {
    encodeRequest(this._v, OP.RESOLVE, { path: host });
    this._netRound();
    if (control(this._v, I_WROTE) < 0) return "";
    return dec.decode(this._v.data.slice(0, control(this._v, I_RES_LEN)));
  }
}

// ── Servicer side: fulfils requests from an async VFS ───────────────────────

/**
 * Build the servicer that runs on the main thread. Returns `{ service }`; wire
 * it to the worker: `worker.onmessage = (e) => { if (e.data === 'go')
 * servicer.service(); }`. Each call reads the pending request, performs it on
 * the async VFS, writes the response, and wakes the worker.
 *
 * @param {SharedArrayBuffer} sab
 * @param {{
 *   stat: Function, list: Function, read: Function, write: Function,
 *   truncate: Function, mkdir: Function, remove: Function,
 * }} vfs  async (promise-returning) SyncVfs-shaped backing
 * @param {{
 *   stdin?: () => Promise<Uint8Array|null>,
 *   winsize?: () => { cols: number, rows: number },
 *   spawn?: (argv: string[], cwd: string) => Promise<number>,
 *   spawnPipeline?: (stages: string[][], cwd: string) => Promise<number>,
 *   spawnRedirect?: (argv: string[], redirs: Array<{fd:number,op:number,path:string}>, cwd: string) => Promise<number>,
 *   spawnCapture?: (argv: string[], cwd: string) => Promise<Uint8Array|null>,
 *   forkRun?: (block: Uint8Array, bg: number) => Promise<number>,
 *   forkCapture?: (block: Uint8Array) => Promise<{captured: Uint8Array, status: number}|null>,
 *   forkPipeline?: (blocks: Uint8Array[], bg: number) => Promise<number>,
 *   stdoutWrite?: (bytes: Uint8Array) => void | Promise<void>,
 *   stdinReadable?: (ms: number) => Promise<boolean>,
 * }} [opts]  stdin chunk reader + spawn/pipeline/redirect/capture callbacks.
 *   `cwd` is ash's live working directory (#143) — it changes on `cd`, so the
 *   applet runs against the right directory instead of a hardcoded /Home.
 *   `spawn(argv)` runs a single command; `spawnPipeline(stages)` runs a pipeline.
 *   `spawnRedirect(argv, redirs)` runs with VFS file redirections.
 *   `spawnCapture(argv)` captures stdout into a Uint8Array (null = not found).
 *   All spawn variants resolve to the exit code (or captured bytes for capture).
 *   `winsize()` returns the LIVE tty size for OP.GET_WINSIZE (vi reflow, #119).
 */
export function createServicer(
  sab: SharedArrayBuffer,
  vfs: VfsService,
  opts: {
    stdin?: () => Promise<Uint8Array | null>;
    terminal?: TerminalIO;
    stdinIsTty?: boolean;
    winsize?: () => { cols: number; rows: number };
    /** Asks the user whether a program may replace the file at `path`. */
    mayReplace?: (path: string) => Promise<ReplaceAnswer>;
    /** The process set its terminal's local modes (termios c_lflag bits). */
    ttyMode?: (lflag: number) => void;
    spawn?: (argv: string[], cwd: string) => Promise<number>;
    spawnPipeline?: (stages: string[][], cwd: string) => Promise<number>;
    spawnRedirect?: (
      argv: string[],
      redirs: Array<{ fd: number; op: number; path: string }>,
      cwd: string,
    ) => Promise<number>;
    spawnCapture?: (argv: string[], cwd: string) => Promise<Uint8Array | null>;
    forkRun?: (block: Uint8Array, bg: number) => Promise<number>;
    forkCapture?: (block: Uint8Array) => Promise<{ captured: Uint8Array; status: number } | null>;
    forkPipeline?: (blocks: Uint8Array[], bg: number) => Promise<number>;
    stdoutWrite?: (bytes: Uint8Array) => void | Promise<void>;
    stdinReadable?: (ms: number) => Promise<boolean>;
    // Ring carved out of a larger buffer (Executor's /mac bridge maps the ring
    // into the guest's shared wasm heap at `_pc_vfs_ring()`); default 0/whole.
    byteOffset?: number;
    byteLength?: number;
    /** Net bridge for SOCK_* / RESOLVE (curl/wget/nslookup). When absent, those
     * ops fail with ENOSYS so a net program reports "connection failed" rather
     * than hanging. */
    net?: NetHandlers;
  } = {},
) {
  const v = viewsOf(sab, opts.byteOffset ?? 0, opts.byteLength);
  const net = opts.net;
  const readStdin = opts.stdin;
  const getWinsize = opts.winsize;
  const doSpawn = opts.spawn;
  const doSpawnPipeline = opts.spawnPipeline;
  const doSpawnRedirect = opts.spawnRedirect;
  const doSpawnCapture = opts.spawnCapture;
  const doForkRun = opts.forkRun;
  const doForkCapture = opts.forkCapture;
  const doForkPipeline = opts.forkPipeline;
  const doStdoutWrite = opts.stdoutWrite;
  const doStdinReadable = opts.stdinReadable;
  let stdinBuf = new Uint8Array(0) as Uint8Array; // leftover from a chunk > size
  let stdinEof = false;
  let ttyBuf = new Uint8Array(0) as Uint8Array;
  let ttyEof = false;

  async function service() {
    // Acquire barrier: pairs with the worker's Atomics.store(TURN) release so
    // the request bytes it wrote to the SAB are visible here. Without this the
    // postMessage('go') alone doesn't order the shared writes — a real-threads
    // (browser) hazard that Bun's scheduling happens to hide.
    Atomics.load(v.ctrl, I_TURN);
    let result = {};
    try {
      const req = decodeRequest(v);
      switch (req.op) {
        case OP.READ_STDIN: {
          // An empty chunk is a write of nothing, not the end: only null is.
          while (stdinBuf.length === 0 && !stdinEof) {
            const chunk = readStdin ? await readStdin() : null;
            if (chunk == null) stdinEof = true;
            else stdinBuf = chunk;
          }
          const n = Math.min(req.argLen, stdinBuf.length);
          const served = new Uint8Array(n);
          served.set(stdinBuf.subarray(0, n));
          result = { bytes: served }; // empty ⇒ EOF
          stdinBuf = stdinBuf.subarray(n);
          break;
        }
        case OP.READ_TTY: {
          if (!opts.terminal) throw new VfsError("ENXIO");
          if (opts.stdinIsTty) {
            while (stdinBuf.length === 0 && !stdinEof) {
              const chunk = await opts.terminal.read();
              if (chunk == null) stdinEof = true;
              else stdinBuf = chunk;
            }
            const n = Math.min(req.argLen, stdinBuf.length);
            result = { bytes: stdinBuf.slice(0, n) };
            stdinBuf = stdinBuf.subarray(n);
          } else {
            while (ttyBuf.length === 0 && !ttyEof) {
              const chunk = await opts.terminal.read();
              if (chunk == null) ttyEof = true;
              else ttyBuf = chunk;
            }
            const n = Math.min(req.argLen, ttyBuf.length);
            result = { bytes: ttyBuf.slice(0, n) };
            ttyBuf = ttyBuf.subarray(n);
          }
          break;
        }
        case OP.WRITE_TTY:
          if (!opts.terminal) throw new VfsError("ENXIO");
          await opts.terminal.write(v.data.slice(0, req.argLen));
          result = { wrote: req.argLen };
          break;
        case OP.POLL_TTY: {
          if (!opts.terminal) throw new VfsError("ENXIO");
          let ready = opts.stdinIsTty
            ? stdinBuf.length > 0 || stdinEof
            : ttyBuf.length > 0 || ttyEof;
          if (!ready && opts.terminal.readable) ready = await opts.terminal.readable(req.argLen);
          result = { wrote: ready ? 1 : 0 };
          break;
        }
        case OP.POLL_STDIN_MS: {
          // read -t (#182): wait up to argLen ms for stdin readability.
          // Leftover buffered bytes / EOF answer immediately.
          let ready = stdinBuf.length > 0 || stdinEof;
          if (!ready && doStdinReadable) ready = await doStdinReadable(req.argLen);
          result = { wrote: ready ? 1 : 0 };
          break;
        }
        case OP.POLL_STDIN: {
          // vi's ESC-lookahead poll (#112): report whether stdin has a byte
          // buffered RIGHT NOW, without consuming. Atomic raw delivery means a
          // full escape sequence (ESC [ A) lands in stdinBuf together, so after
          // vi reads the ESC the '[' and 'A' are already here → answer truthful
          // readability instead of the old timeout-threshold guess. A lone ESC
          // leaves stdinBuf empty → not readable → taken as ESC. EOF counts as
          // readable (the follow-up read returns EOF and vi handles it).
          result = { wrote: stdinBuf.length > 0 || stdinEof ? 1 : 0 };
          break;
        }
        case OP.TTY_MODE: {
          opts.ttyMode?.(req.argLen);
          result = { wrote: 0 };
          break;
        }
        case OP.GET_WINSIZE: {
          // Live tty winsize for vi's TIOCGWINSZ shim (#119): packed
          // (cols<<16)|rows; 0 when the host has no winsize callback (non-tty
          // spawn) so the C side falls back to the COLUMNS/LINES env.
          const ws = getWinsize ? getWinsize() : null;
          result = { wrote: ws ? (((ws.cols & 0xffff) << 16) | (ws.rows & 0xffff)) >>> 0 : 0 };
          break;
        }
        case OP.WRITE_STDOUT: {
          // #180: blocking stdout for fork children. The job layer defers
          // calling service() while the job is stopped, so the child parks
          // here — suspension at the next write, and real backpressure.
          const outBytes = v.data.slice(0, control(v, I_REQ_LEN));
          if (doStdoutWrite) await doStdoutWrite(outBytes);
          result = { wrote: outBytes.length };
          break;
        }
        case OP.STAT:
          result = { bytes: enc.encode(JSON.stringify(await vfs.stat(req.path))) };
          break;
        case OP.SYNC:
          if (!vfs.sync) result = { status: ERRNO.ENOSYS };
          else await vfs.sync();
          break;
        case OP.LIST:
          result = { bytes: enc.encode(JSON.stringify(await vfs.list(req.path))) };
          break;
        case OP.READ:
          result = { bytes: await vfs.read(req.path, req.offset, req.argLen) };
          break;
        case OP.WRITE:
          if (req.writeData === null) throw new VfsError("EINVAL", req.path);
          result = { wrote: await vfs.write(req.path, req.offset, req.writeData) };
          break;
        case OP.TRUNCATE:
          await vfs.truncate(req.path, req.argLen);
          break;
        case OP.MKDIR:
          await vfs.mkdir(req.path);
          break;
        case OP.REMOVE:
          await vfs.remove(req.path);
          break;
        case OP.MOVE: {
          // src = req.path; dst rides the data region (argLen bytes after it).
          if (typeof vfs.move !== "function") {
            result = { status: ERRNO.EPERM };
            break;
          }
          const dst = dec.decode(
            v.data.slice(control(v, I_REQ_LEN), control(v, I_REQ_LEN) + req.argLen),
          );
          await vfs.move(req.path, dst);
          break;
        }
        case OP.THROW_AWAY:
          if (!vfs.throwAway) result = { status: ERRNO.ENOSYS };
          else await vfs.throwAway(req.path);
          break;
        case OP.MAY_REPLACE:
          if (!opts.mayReplace) result = { status: ERRNO.ENOSYS };
          else result = { wrote: REPLACE_ANSWERS.indexOf(await opts.mayReplace(req.path)) };
          break;
        case OP.SPAWN: {
          // SPAWN is serviced asynchronously: the worker is parked in
          // Atomics.wait while the applet runs on the main thread. When the
          // applet exits, we write the exit code and wake the worker.
          const { argv, cwd } = decodeSpawn(v);
          let exitCode = 127;
          if (doSpawn) {
            try {
              exitCode = await doSpawn(argv, cwd);
            } catch {
              exitCode = 1;
            }
          }
          encodeSpawnResult(v, exitCode);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return; // skip the generic encodeResponse + wake below
        }
        case OP.SPAWN_PIPELINE: {
          // Like OP.SPAWN but for a multi-stage pipeline. The worker is parked
          // while the stages run concurrently on the main thread with
          // pipe-wired stdio (M5). The last stage's exit code is returned.
          const { stages, cwd } = decodeSpawnPipeline(v);
          let pipeExitCode = 127;
          if (doSpawnPipeline) {
            try {
              pipeExitCode = await doSpawnPipeline(stages, cwd);
            } catch {
              pipeExitCode = 1;
            }
          }
          encodeSpawnResult(v, pipeExitCode);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return; // skip the generic encodeResponse + wake below
        }
        case OP.SPAWN_REDIRECT: {
          // M3a: spawn a single command with file redirections. The host opens
          // the VFS files and wires them as the applet's stdio streams, then
          // returns the exit code.
          const { argv: rdArgv, redirs, cwd } = decodeSpawnRedirect(v);
          let rdExitCode = 127;
          if (doSpawnRedirect) {
            try {
              rdExitCode = await doSpawnRedirect(rdArgv, redirs, cwd);
            } catch {
              rdExitCode = 1;
            }
          }
          encodeSpawnResult(v, rdExitCode);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.SPAWN_CAPTURE: {
          // M3b: run a command and capture its stdout. The captured bytes are
          // written into the SAB data region; I_WROTE holds the byte count.
          // If the command is not an external applet, returns error status (I_STATUS=1).
          const { argv: capArgv, cwd } = decodeSpawnCapture(v);
          let captured = null;
          if (doSpawnCapture) {
            try {
              captured = await doSpawnCapture(capArgv, cwd);
            } catch {
              captured = null;
            }
          }
          encodeSpawnCaptureResult(v, captured);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.FORK_RUN: {
          // M6 (#106 item 1): run a serialized forkshell block in a fresh
          // sh.wasm child. The worker is parked in Atomics.wait while the
          // child runs (foreground) — or woken immediately for bg=1.
          const { block, bg } = decodeFork(v);
          let forkExitCode = -1;
          if (doForkRun) {
            try {
              forkExitCode = await doForkRun(block, bg);
            } catch {
              forkExitCode = -1;
            }
          }
          encodeSpawnResult(v, forkExitCode);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.FORK_CAPTURE: {
          // M6: $(shell-code) — run the block in a child shell, capture its
          // stdout into the SAB data region, report its exit status.
          const { block: capBlock } = decodeFork(v);
          let forkCaptured = null;
          if (doForkCapture) {
            try {
              forkCaptured = await doForkCapture(capBlock);
            } catch {
              forkCaptured = null;
            }
          }
          encodeForkCaptureResult(
            v,
            forkCaptured ? { captured: forkCaptured.captured, status: forkCaptured.status } : null,
          );
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.FORK_PIPELINE: {
          // M6b: pipeline of forkshell stages, host-piped (see forkPipeline).
          const { blocks, bg: plBg } = decodeForkPipeline(v);
          let plExitCode = -1;
          if (doForkPipeline) {
            try {
              plExitCode = await doForkPipeline(blocks, plBg);
            } catch {
              plExitCode = -1;
            }
          }
          encodeSpawnResult(v, plExitCode);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.SOCK_CONNECT: {
          // connect(fd, host, port). fd rides argOff, port argLen, host the
          // path field. Optimistic like the Wine winsock bridge: Wisp has no
          // connect-ack, so "success" means the stream opened; an unreachable
          // host surfaces as a reset on the first recv.
          const fd = control(v, I_ARG_OFF);
          const port = control(v, I_ARG_LEN);
          const host = dec.decode(v.data.slice(0, control(v, I_REQ_LEN)));
          let rc = -NET_ERR.ENOSYS;
          if (net) {
            try {
              rc = await net.connect(fd, host, port);
            } catch {
              rc = -NET_ERR.ECONNREFUSED;
            }
          }
          encodeSpawnResult(v, rc); // reuse: I_STATUS=0, I_WROTE=rc, I_RES_LEN=0
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.SOCK_SEND: {
          const fd = control(v, I_ARG_OFF);
          const bytes = v.data.slice(0, control(v, I_ARG_LEN));
          let rc = -NET_ERR.ENOSYS;
          if (net) {
            try {
              rc = await net.send(fd, bytes);
            } catch {
              rc = -NET_ERR.ENOTCONN;
            }
          }
          encodeSpawnResult(v, rc);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.SOCK_RECV: {
          const fd = control(v, I_ARG_OFF);
          const maxlen = control(v, I_ARG_LEN);
          const nonblock = v.ctrl[I_WROTE] === 1; // request-side flag
          let out: { bytes: Uint8Array; status: number } = {
            bytes: new Uint8Array(0),
            status: -NET_ERR.ENOSYS,
          };
          if (net) {
            try {
              out = await net.recv(fd, maxlen, nonblock);
            } catch {
              out = { bytes: new Uint8Array(0), status: -NET_ERR.ECONNRESET };
            }
          }
          // status (count / 0 EOF / -errno) rides I_WROTE; bytes ride the data
          // region (I_RES_LEN) when count > 0.
          const bytes = out.status > 0 ? out.bytes : null;
          encodeResponse(v, { status: 0, bytes, wrote: out.status });
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.SOCK_CLOSE: {
          if (net) {
            try {
              await net.close(control(v, I_ARG_OFF));
            } catch {
              /* teardown races are benign */
            }
          }
          encodeSpawnResult(v, 0);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.SOCK_POLL: {
          const fd = control(v, I_ARG_OFF);
          const timeoutMs = control(v, I_ARG_LEN);
          let mask = 0;
          if (net) {
            try {
              mask = await net.poll(fd, timeoutMs);
            } catch {
              mask = POLL_CLOSED;
            }
          }
          encodeSpawnResult(v, mask);
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.RESOLVE: {
          const host = dec.decode(v.data.slice(0, control(v, I_REQ_LEN)));
          let ip: string | null = null;
          if (net) {
            try {
              ip = await net.resolve(host);
            } catch {
              ip = null;
            }
          }
          encodeResponse(v, {
            status: 0,
            bytes: ip ? enc.encode(ip) : null,
            wrote: ip ? 0 : -NET_ERR.ECONNREFUSED,
          });
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        case OP.LOCAL_ADDR: {
          let addr: string | null = null;
          if (net?.localAddr) {
            try {
              addr = await net.localAddr();
            } catch {
              addr = null;
            }
          }
          encodeResponse(v, {
            status: 0,
            bytes: addr ? enc.encode(addr) : null,
            wrote: addr ? 0 : -NET_ERR.ENOTCONN,
          });
          Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
          Atomics.notify(v.ctrl, I_TURN);
          return;
        }
        default:
          result = { status: ERRNO.EINVAL };
      }
    } catch (e) {
      const code =
        e && typeof e === "object" && "code" in e
          ? (e as { code: keyof typeof ERRNO }).code
          : undefined;
      result = { status: (code !== undefined ? ERRNO[code] : undefined) ?? ERRNO.EIO };
    }
    encodeResponse(v, result);
    Atomics.store(v.ctrl, I_TURN, TURN_WORKER);
    Atomics.notify(v.ctrl, I_TURN);
  }

  return { service };
}
