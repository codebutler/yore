// winsock.ts — a synchronous BSD/winsock → Wisp bridge for the Wine guest.
//
// Wine runs its x86/Win32 interpreter single-threaded inside a Worker, and a
// guest `recv()` is a BLOCKING call: the interpreter must not return until
// bytes (or a close) arrive. We get that with the same SharedArrayBuffer +
// Atomics futex the live-drive VFS uses (sdk/system/kernel/futex.ts): the worker
// parks on `Atomics.wait` while the main-thread SHELL services the request
// against a real (async) network — a Wisp client to a third-party gateway.
//
//   worker (guest-main.ts)            shell (wine-worker-shell.ts, main thread)
//   ───────────────────────           ─────────────────────────────────────────
//   SyncSockClient.recv(fd, n)   ──►  createSockServicer(sab, net).service()
//     encode request into SAB           read request, drive the WispClient
//     onGo() → post {go, net}           (recv AWAITS onData/onClose)
//     Atomics.wait  (parked) ◄────────  encode response, Atomics.notify
//
// Unlike the VFS servicer (every op completes synchronously) a blocking `recv`
// may have NO data yet — its `service()` awaits until the stream delivers data
// or closes. The worker would then sit in an unbounded `Atomics.wait` and stop
// heart-beating, so the shell's 4s freeze watchdog would kill the guest. The
// client therefore parks in a BOUNDED wait loop and posts a heartbeat each
// slice, keeping the watchdog fed across a long blocking recv (see `_round`).
//
// The module is DOM-free (webworker/es2022 libs only — SharedArrayBuffer,
// Atomics, TextEncoder) so it compiles under the wine no-DOM gate and is
// headless bun-testable: the servicer takes an injected `NetBackend`, so tests
// drive it with a fake network and the real SAB codecs (winsock.test.ts). The
// only live network (a WebSocket via sdk/system/vnet/internal/wan/wisp-client.ts) is adapted
// into a NetBackend on the main thread, never imported here.
import { armTurnPump } from "../sab-pump.ts";

// ── Wire constants ──────────────────────────────────────────────────────────

/** Op codes (ctrl[I_OP]). */
export const SOCK_OP = {
  SOCKET: 1, // (af,type,proto) → fd | -1
  CONNECT: 2, // (fd, port) + host bytes → 0 | -wsa
  SEND: 3, // (fd) + bytes → count | -1
  RECV: 4, // (fd, maxlen, nonblock) → count(>=0, 0=EOF) | -wsa
  CLOSE: 5, // (fd) → 0
  POLL: 6, // (fd) readiness mask: bit 0 readable/EOF, bit 1 writable
} as const;

/** Winsock error codes we surface (WSAGetLastError). */
export const WSA = {
  OK: 0,
  EINVAL: 10022,
  EWOULDBLOCK: 10035,
  ENOTCONN: 10057,
  ECONNRESET: 10054,
  ECONNREFUSED: 10061,
  ENETDOWN: 10050,
  /** Protocol wrong type for socket (no UDP backend). */
  EPROTOTYPE: 10041,
} as const;

export const AF_INET = 2;
export const SOCK_STREAM = 1;
export const SOCK_DGRAM = 2;
export const INVALID_SOCKET = -1;
export const SOCKET_ERROR = -1;
/** ioctlsocket FIONBIO command (set/clear non-blocking mode). */
export const FIONBIO = 0x8004667e;
/** inet_addr / gethostbyname failure sentinel. */
export const INADDR_NONE = 0xffffffff;

// SAB layout: an Int32 control header + a byte data region.
const I_TURN = 0; // 0 = worker owns (writes request); 1 = servicer owns
const I_OP = 1;
const I_FD = 2;
const I_A = 3; // maxlen (RECV) | port (CONNECT) | af (SOCKET)
const I_B = 4; // nonblock (RECV) | type (SOCKET)
const I_C = 5; // proto (SOCKET)
const I_STATUS = 6; // response: op-specific int (fd / count / flag / -wsa)
const I_LEN = 7; // payload byte length (request host/bytes, response recv bytes)
const HEADER_SLOTS = 8;
const DATA_OFFSET = HEADER_SLOTS * 4;

const TURN_WORKER = 0;
const TURN_SERVICER = 1;

const DEFAULT_DATA_BYTES = 256 * 1024; // per-round send/recv chunk ceiling

function requiredAt<T>(values: ArrayLike<T>, index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

/** Synthetic address block handed out by gethostbyname (10.255.0.0/16). These
 *  never leave the guest — connect() maps them back to the original hostname,
 *  which the Yore host-socket seam (sdk/system/vnet/internal hostConnect) then routes: a name in
 *  Yore's local DNS records resolves on-LAN, any other name is resolved by the
 *  Wisp relay. s_addr is little-endian as the guest reads sin_addr (== the value
 *  inet_addr would return). */
const SYN_PREFIX = [10, 255] as const; // first two octets

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Allocate the shared buffer both sides map. */
export function createSockSab(dataBytes = DEFAULT_DATA_BYTES): SharedArrayBuffer {
  return new SharedArrayBuffer(DATA_OFFSET + dataBytes);
}

function viewsOf(sab: SharedArrayBuffer) {
  return {
    ctrl: new Int32Array(sab, 0, HEADER_SLOTS),
    data: new Uint8Array(sab, DATA_OFFSET),
    capacity: sab.byteLength - DATA_OFFSET,
  };
}

/** s_addr (little-endian, as the guest stores sin_addr) → "a.b.c.d". */
export function addrToDotted(sAddr: number): string {
  const a = sAddr & 0xff;
  const b = (sAddr >>> 8) & 0xff;
  const c = (sAddr >>> 16) & 0xff;
  const d = (sAddr >>> 24) & 0xff;
  return `${String(a)}.${String(b)}.${String(c)}.${String(d)}`;
}

/** Parse "a.b.c.d" → s_addr (little-endian), or INADDR_NONE if malformed. */
export function dottedToAddr(cp: string): number {
  const parts = cp.trim().split(".");
  if (parts.length !== 4) return INADDR_NONE;
  let addr = 0;
  for (let i = 0; i < 4; i++) {
    const part = requiredAt(parts, i, "IPv4 address octet");
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255 || !/^\d+$/.test(part)) return INADDR_NONE;
    addr |= n << (i * 8);
  }
  return addr >>> 0;
}

// ── Worker side: the synchronous client ─────────────────────────────────────

export interface SockClientOptions {
  /** Post `{ type: "go", drive: "net" }` so the shell services this request. */
  onGo: () => void;
  /** Post `{ type: "heartbeat" }` — kept alive during a long blocking recv so
   *  the shell's freeze watchdog doesn't kill the parked guest. */
  heartbeat: () => void;
  /** Atomics.wait slice while parked (ms). Must be < the watchdog timeout so a
   *  heartbeat lands each slice. Default 250. */
  waitSliceMs?: number;
}

/** Result of a recv round: a status (>=0 byte count, 0 = graceful EOF, <0 =
 *  -WSA error) plus the received bytes when count > 0. */
export interface RecvResult {
  status: number;
  bytes: Uint8Array;
}

export class SyncSockClient {
  private ctrl: Int32Array;
  private data: Uint8Array;
  private capacity: number;
  private onGo: () => void;
  private heartbeat: () => void;
  private waitSliceMs: number;

  // Worker-local DNS: gethostbyname assigns a synthetic s_addr and remembers
  // it so a later connect() to that address recovers the real hostname.
  private synToHost = new Map<number, string>();
  private hostToSyn = new Map<string, number>();
  private nextSyn = 1;
  // Sockets switched to non-blocking via ioctlsocket(FIONBIO).
  private nonblocking = new Set<number>();
  private lastErr: number = WSA.OK;

  constructor(sab: SharedArrayBuffer, opts: SockClientOptions) {
    const v = viewsOf(sab);
    this.ctrl = v.ctrl;
    this.data = v.data;
    this.capacity = v.capacity;
    this.onGo = opts.onGo;
    this.heartbeat = opts.heartbeat;
    this.waitSliceMs = opts.waitSliceMs ?? 250;
    Atomics.store(this.ctrl, I_TURN, TURN_WORKER);
  }

  /** WSAGetLastError. */
  lastError(): number {
    return this.lastErr;
  }

  /** Surface a winsock error for the next WSAGetLastError (e.g. WSAEWOULDBLOCK
   *  after a non-blocking connect kicked off via WSAAsyncSelect). */
  setLastError(err: number): void {
    this.lastErr = err;
  }

  /** gethostbyname: assign (or reuse) a synthetic s_addr for `host`. Returns
   *  the s_addr the guest stores in sin_addr; 0 for an empty name. */
  assignAddr(host: string): number {
    const name = host.trim().toLowerCase();
    if (!name) return 0;
    const existing = this.hostToSyn.get(name);
    if (existing !== undefined) return existing;
    const n = this.nextSyn++;
    // 10.255.<hi>.<lo>, little-endian s_addr.
    const sAddr =
      (SYN_PREFIX[0] | (SYN_PREFIX[1] << 8) | (((n >> 8) & 0xff) << 16) | ((n & 0xff) << 24)) >>> 0;
    this.synToHost.set(sAddr, name);
    this.hostToSyn.set(name, sAddr);
    return sAddr;
  }

  /** Recover the hostname for a connect target: a synthetic address maps back
   *  to its name; any other address passes through as a literal dotted IP, which
   *  the host-socket seam routes directly (on-LAN if it's in Yore's subnet, else
   *  out the Wisp uplink). */
  hostForAddr(sAddr: number): string {
    return this.synToHost.get(sAddr >>> 0) ?? addrToDotted(sAddr);
  }

  isNonblocking(fd: number): boolean {
    return this.nonblocking.has(fd);
  }
  setNonblocking(fd: number, on: boolean): void {
    if (on) this.nonblocking.add(fd);
    else this.nonblocking.delete(fd);
  }

  socket(af: number, type: number, proto: number): number {
    this.ctrl[I_A] = af;
    this.ctrl[I_B] = type;
    this.ctrl[I_C] = proto;
    this._round(SOCK_OP.SOCKET, 0);
    const fd = requiredAt(this.ctrl, I_STATUS, "Winsock control response");
    if (fd < 0) this.lastErr = WSA.ENETDOWN;
    return fd;
  }

  /** connect(fd, host, port). Optimistic: Wisp has no connect-ack, so success
   *  means the CONNECT stream was opened — an unreachable host surfaces later
   *  as a reset on the first recv/send. Returns 0 or SOCKET_ERROR.
   *  Uses a deferred (heartbeated) wait: hostConnect → shell-server ash spawn
   *  can exceed the shell's 4s freeze watchdog if we park without beats. */
  connect(fd: number, host: string, port: number): number {
    const hostBytes = enc.encode(host.slice(0, this.capacity));
    this.ctrl[I_FD] = fd;
    this.ctrl[I_A] = port & 0xffff;
    this.data.set(hostBytes, 0);
    this.ctrl[I_LEN] = hostBytes.length;
    this._round(SOCK_OP.CONNECT, /* deferred */ 1);
    const st = requiredAt(this.ctrl, I_STATUS, "Winsock control response");
    if (st < 0) {
      this.lastErr = -st;
      return SOCKET_ERROR;
    }
    return 0;
  }

  /** send(fd, bytes). Returns the count accepted (may be < bytes.length — the
   *  guest's send loop resends the tail) or SOCKET_ERROR. */
  send(fd: number, bytes: Uint8Array): number {
    const n = Math.min(bytes.length, this.capacity);
    this.ctrl[I_FD] = fd;
    this.data.set(bytes.subarray(0, n), 0);
    this.ctrl[I_LEN] = n;
    this._round(SOCK_OP.SEND, 0);
    const st = requiredAt(this.ctrl, I_STATUS, "Winsock control response");
    if (st < 0) {
      this.lastErr = WSA.ENOTCONN;
      return SOCKET_ERROR;
    }
    return st;
  }

  /** recv(fd, maxlen). Blocking unless the socket is non-blocking. */
  recv(fd: number, maxlen: number): RecvResult {
    this.ctrl[I_FD] = fd;
    this.ctrl[I_A] = Math.min(maxlen, this.capacity);
    this.ctrl[I_B] = this.nonblocking.has(fd) ? 1 : 0;
    this.ctrl[I_LEN] = 0;
    this._round(SOCK_OP.RECV, /* deferred */ 1);
    const st = requiredAt(this.ctrl, I_STATUS, "Winsock control response");
    if (st < 0) {
      this.lastErr = -st;
      return { status: st, bytes: new Uint8Array(0) };
    }
    const len = requiredAt(this.ctrl, I_LEN, "Winsock response length");
    return { status: st, bytes: this.data.slice(0, len) };
  }

  close(fd: number): void {
    this.ctrl[I_FD] = fd;
    this._round(SOCK_OP.CLOSE, 0);
    this.nonblocking.delete(fd);
  }

  /** poll(fd) readiness mask: bit 0 readable/EOF, bit 1 writable. */
  poll(fd: number): number {
    this.ctrl[I_FD] = fd;
    this._round(SOCK_OP.POLL, 0);
    return requiredAt(this.ctrl, I_STATUS, "Winsock control response");
  }

  /** Yield without a round trip (select's inter-poll idle): a bounded park on
   *  the already-worker-owned turn cell that always times out, with a heartbeat
   *  so a long select() keeps the watchdog fed. */
  idleWait(ms: number): void {
    const slice = Math.min(ms, this.waitSliceMs);
    Atomics.wait(this.ctrl, I_TURN, TURN_WORKER, slice);
    this.heartbeat();
  }

  /** Hand the request to the servicer and park until it responds. `deferred`
   *  rounds (recv) may block for a long time, so wait in bounded slices and
   *  heartbeat each one; fast rounds still exit on the first (immediate) slice. */
  private _round(op: number, deferred: number): void {
    this.ctrl[I_OP] = op;
    Atomics.store(this.ctrl, I_TURN, TURN_SERVICER);
    // Wake the servicer's Atomics.waitAsync pump (sab-pump.ts) via the SAB
    // itself — the onGo postMessage below is unreliable from a blocked worker
    // (Chromium defers outbound worker messages until yield/GC; #859).
    Atomics.notify(this.ctrl, I_TURN);
    this.onGo();
    // Re-check the turn value (not the wait return): a servicer that finished
    // before we parked leaves "not-equal", and a spurious wake still loops.
    while (Atomics.load(this.ctrl, I_TURN) === TURN_SERVICER) {
      Atomics.wait(this.ctrl, I_TURN, TURN_SERVICER, this.waitSliceMs);
      if (Atomics.load(this.ctrl, I_TURN) !== TURN_SERVICER) break;
      if (deferred) this.heartbeat();
    }
  }
}

// ── Main side: the servicer ─────────────────────────────────────────────────

/** One live upstream connection, as the servicer drives it. `onData`/`onClose`
 *  are assigned by the servicer; the backend calls them. */
export interface SockStream {
  send(bytes: Uint8Array): void;
  close(): void;
  onData: ((bytes: Uint8Array) => void) | null;
  onClose: ((error: boolean) => void) | null;
}

/** The async network the servicer drives (a WispClient adapter on main). */
export interface NetBackend {
  /** Open a stream to host:port. May reject (offline / bad provider). */
  connect(host: string, port: number): Promise<SockStream>;
  /**
   * Connected UDP (Phase 2). Optional — when missing, SOCK_DGRAM connect
   * returns WSAEPROTOTYPE. Same SockStream shape as TCP (send → datagram).
   */
  udpConnect?(host: string, port: number): Promise<SockStream>;
}

interface FdState {
  stream: SockStream | null;
  /** SOCK_STREAM (1) or SOCK_DGRAM (2). */
  type: number;
  rx: Uint8Array[];
  rxHead: number; // read offset into rx[0]
  rxLen: number; // total buffered bytes
  closed: boolean;
  error: boolean;
  waiter: (() => void) | null; // resolves a blocked recv when data/close arrives
}

export interface SockServicer {
  /** True when this call claimed a round; false when another wake already owns it. */
  service(): Promise<boolean>;
  /** Non-blocking connect for WSAAsyncSelect sockets: attach the stream and
   *  fire FD_CONNECT/FD_WRITE (or FD_CONNECT with err) via onSockEvent. The
   *  worker must NOT park on the SAB for this — ash spawn can outlast a run
   *  slice and trip the freeze watchdog. */
  connectAsync(fd: number, host: string, port: number): Promise<void>;
  /** Close every live stream (guest teardown). */
  closeAll(): void;
}

/** FD_* bits from winsock.h — posted to WSAAsyncSelect interested windows. */
export const FD = {
  READ: 0x01,
  WRITE: 0x02,
  OOB: 0x04,
  ACCEPT: 0x08,
  CONNECT: 0x10,
  CLOSE: 0x20,
} as const;

export type SockEventNotify = (fd: number, event: number, err?: number) => void;

export function createSockServicer(
  sab: SharedArrayBuffer,
  net: NetBackend,
  onSockEvent?: SockEventNotify,
  opts?: {
    /**
     * Arm the SAB-native wake (sab-pump.ts). Opt-in by the page driver only:
     * an armed Atomics.waitAsync waiter keeps a Node/bun process alive, so
     * headless tests (which call service() directly) must not arm one.
     */
    sabWake?: boolean;
    /** Transition-only diagnostics for the socket seam. */
    debug?: (message: string) => void;
  },
): SockServicer {
  const { ctrl, data, capacity } = viewsOf(sab);
  const fds = new Map<number, FdState>();
  let nextFd = 1;
  const lastPoll = new Map<number, number>();
  const debug = opts?.debug;
  function preview(bytes: Uint8Array): string {
    if (!debug) return "";
    const shown = bytes.subarray(0, 96);
    const hex = Array.from(shown, (b) => b.toString(16).padStart(2, "0")).join("");
    const text = Array.from(shown, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "."))
      .join("")
      .trim();
    return ` hex=${hex}${bytes.length > shown.length ? "…" : ""} text=${JSON.stringify(text)}`;
  }

  function newFd(type = SOCK_STREAM): FdState {
    return {
      stream: null,
      type,
      rx: [],
      rxHead: 0,
      rxLen: 0,
      closed: false,
      error: false,
      waiter: null,
    };
  }

  function wake(s: FdState): void {
    const w = s.waiter;
    if (w) {
      s.waiter = null;
      w();
    }
  }

  function drain(s: FdState, max: number): Uint8Array {
    const out = new Uint8Array(Math.min(max, s.rxLen));
    let filled = 0;
    while (filled < out.length && s.rx.length) {
      const head = requiredAt(s.rx, 0, "Winsock receive queue");
      const avail = head.length - s.rxHead;
      const take = Math.min(avail, out.length - filled);
      out.set(head.subarray(s.rxHead, s.rxHead + take), filled);
      filled += take;
      s.rxHead += take;
      if (s.rxHead >= head.length) {
        s.rx.shift();
        s.rxHead = 0;
      }
    }
    s.rxLen -= filled;
    return out;
  }

  function respondInt(status: number): void {
    servingToken = 0; // round is over the moment we respond (see service())
    ctrl[I_STATUS] = status;
    ctrl[I_LEN] = 0;
    flip();
  }
  function respondBytes(bytes: Uint8Array): void {
    servingToken = 0; // round is over the moment we respond (see service())
    data.set(bytes, 0);
    ctrl[I_STATUS] = bytes.length;
    ctrl[I_LEN] = bytes.length;
    flip();
  }
  function flip(): void {
    Atomics.store(ctrl, I_TURN, TURN_WORKER);
    Atomics.notify(ctrl, I_TURN);
  }

  /**
   * Non-zero while a round is being served — the SAB-pump wake and the
   * fallback postMessage go can both land for the same round, and a blocking
   * RECV holds the turn across an await; a second entry would double-respond.
   * The guard must CLEAR SYNCHRONOUSLY at respond time (not in a finally):
   * the client protocol allows back-to-back synchronous rounds with no
   * microtask checkpoint between them, and the client blocks its thread in
   * Atomics.wait — a microtask-deferred release deadlocks it. The token lets
   * the (still microtask-timed) finally detect that a NEWER round took the
   * guard and leave it alone.
   */
  let servingToken = 0;
  let tokenSeq = 0;
  async function service(): Promise<boolean> {
    if (servingToken !== 0) return false;
    if (Atomics.load(ctrl, I_TURN) !== TURN_SERVICER) return false;
    const token = ++tokenSeq;
    servingToken = token;
    try {
      await serviceLocked();
      return true;
    } finally {
      if (servingToken === token) servingToken = 0;
    }
  }

  async function serviceLocked(): Promise<void> {
    const op = requiredAt(ctrl, I_OP, "Winsock control request");
    const fd = requiredAt(ctrl, I_FD, "Winsock control request");
    switch (op) {
      case SOCK_OP.SOCKET: {
        // I_B = type (SOCK_STREAM=1, SOCK_DGRAM=2). 0 / missing → STREAM
        // (older encodeRequest tests omit type).
        let type = requiredAt(ctrl, I_B, "Winsock socket type") | 0;
        if (type === 0) type = SOCK_STREAM;
        if (type !== SOCK_STREAM && type !== SOCK_DGRAM) {
          respondInt(-WSA.EINVAL);
          return;
        }
        if (type === SOCK_DGRAM && !net.udpConnect) {
          respondInt(-WSA.EPROTOTYPE);
          return;
        }
        const id = nextFd++;
        fds.set(id, newFd(type));
        debug?.(`socket fd=${String(id)} type=${String(type)}`);
        respondInt(id);
        return;
      }
      case SOCK_OP.CONNECT: {
        const s = fds.get(fd);
        if (!s) {
          respondInt(-WSA.EINVAL);
          return;
        }
        const port = requiredAt(ctrl, I_A, "Winsock connection port");
        const host = dec.decode(data.slice(0, requiredAt(ctrl, I_LEN, "Winsock request length")));
        try {
          await attachStream(fd, s, host, port);
          debug?.(`connect fd=${String(fd)} ${host}:${String(port)} status=0`);
          respondInt(0);
          return;
        } catch (error) {
          s.closed = true;
          s.error = true;
          debug?.(`connect fd=${String(fd)} ${host}:${String(port)} error=${String(error)}`);
          respondInt(-WSA.ECONNREFUSED);
          return;
        }
      }
      case SOCK_OP.SEND: {
        const s = fds.get(fd);
        if (!s || !s.stream || s.closed) {
          respondInt(-WSA.ENOTCONN);
          return;
        }
        const length = requiredAt(ctrl, I_LEN, "Winsock request length");
        const bytes = data.slice(0, length);
        s.stream.send(bytes);
        debug?.(`send fd=${String(fd)} bytes=${String(bytes.length)}${preview(bytes)}`);
        respondInt(length);
        return;
      }
      case SOCK_OP.RECV: {
        const s = fds.get(fd);
        if (!s) {
          respondInt(-WSA.EINVAL);
          return;
        }
        const maxlen = Math.min(requiredAt(ctrl, I_A, "Winsock receive length"), capacity);
        const nonblock = requiredAt(ctrl, I_B, "Winsock receive mode") === 1;
        while (s.rxLen === 0 && !s.closed) {
          if (nonblock) {
            respondInt(-WSA.EWOULDBLOCK);
            return;
          }
          await new Promise<void>((res) => {
            s.waiter = res;
          });
        }
        if (s.rxLen === 0) {
          // Closed with nothing buffered: graceful EOF (0), or a reset error.
          debug?.(`recv fd=${String(fd)} ${s.error ? "reset" : "eof"}`);
          respondInt(s.error ? -WSA.ECONNRESET : 0);
          return;
        }
        const bytes = drain(s, maxlen);
        debug?.(`recv fd=${String(fd)} bytes=${String(bytes.length)}`);
        respondBytes(bytes);
        return;
      }
      case SOCK_OP.CLOSE: {
        const s = fds.get(fd);
        if (s) {
          s.stream?.close();
          fds.delete(fd);
        }
        lastPoll.delete(fd);
        debug?.(`close fd=${String(fd)}`);
        respondInt(0);
        return;
      }
      case SOCK_OP.POLL: {
        const s = fds.get(fd);
        // Match poll/select readiness rather than returning an enum: bit 0 is
        // readable, bit 1 writable. The old
        // 0=idle / 1=readable / 2=closed encoding therefore made a healthy
        // connected socket look permanently non-writable, so mIRC completed
        // connect() but never sent NICK/USER. A closed socket is readable so
        // recv() can surface EOF/reset; an attached live stream is writable.
        const ready = !s || s.closed ? 1 : (s.rxLen > 0 ? 1 : 0) | (s.stream ? 2 : 0);
        if (lastPoll.get(fd) !== ready) {
          lastPoll.set(fd, ready);
          debug?.(`poll fd=${String(fd)} ready=${String(ready)}`);
        }
        respondInt(ready);
        return;
      }
      default:
        respondInt(-WSA.EINVAL);
        return;
    }
  }

  async function attachStream(fd: number, s: FdState, host: string, port: number): Promise<void> {
    const stream =
      s.type === SOCK_DGRAM
        ? await (net.udpConnect?.bind(net) ?? (() => Promise.reject(new Error("no udp"))))(
            host,
            port,
          )
        : await net.connect(host, port);
    // Fd may have been closed while we awaited.
    if (!fds.has(fd)) {
      stream.close();
      return;
    }
    s.stream = stream;
    stream.onData = (b) => {
      s.rx.push(b.slice());
      s.rxLen += b.length;
      debug?.(
        `data fd=${String(fd)} bytes=${String(b.length)} buffered=${String(s.rxLen)}${preview(b)}`,
      );
      wake(s);
      // Notify after the first byte of a burst; PuTTY's FD_READ handler
      // drains with recv() (non-blocking under WSAAsyncSelect).
      onSockEvent?.(fd, FD.READ);
    };
    stream.onClose = (error) => {
      s.closed = true;
      s.error = error;
      s.stream = null;
      wake(s);
      onSockEvent?.(fd, FD.CLOSE, error ? WSA.ECONNRESET : 0);
    };
  }

  async function connectAsync(fd: number, host: string, port: number): Promise<void> {
    const s = fds.get(fd);
    if (!s) {
      onSockEvent?.(fd, FD.CONNECT, WSA.EINVAL);
      return;
    }
    try {
      await attachStream(fd, s, host, port);
      if (!fds.has(fd)) return;
      onSockEvent?.(fd, FD.CONNECT);
      onSockEvent?.(fd, FD.WRITE);
    } catch {
      s.closed = true;
      s.error = true;
      onSockEvent?.(fd, FD.CONNECT, WSA.ECONNREFUSED);
    }
  }

  let servicerClosed = false;
  function closeAll(): void {
    servicerClosed = true;
    for (const s of fds.values()) {
      s.stream?.close();
      s.closed = true;
      wake(s);
    }
    fds.clear();
    // Release the pump's pending waitAsync waiter (it re-checks closed).
    Atomics.notify(ctrl, I_TURN);
  }

  // SAB-native wake (see sab-pump.ts) — the postMessage go stays as fallback.
  if (opts?.sabWake) armTurnPump(ctrl, I_TURN, TURN_WORKER, service, () => servicerClosed);
  return { service, connectAsync, closeAll };
}

// ── Test helpers ────────────────────────────────────────────────────────────
// The SAB layout is private; these let winsock.test.ts poke a request and read
// a response directly against the servicer (the client's own round can't be
// driven on a single-threaded test main loop — its Atomics.wait would block the
// microtask that flips the turn). Underscored: not part of the runtime API.

export function _encodeRequest(
  sab: SharedArrayBuffer,
  req: { op: number; fd?: number; a?: number; b?: number; c?: number; payload?: Uint8Array },
): void {
  const { ctrl, data } = viewsOf(sab);
  ctrl[I_OP] = req.op;
  ctrl[I_FD] = req.fd ?? 0;
  ctrl[I_A] = req.a ?? 0;
  ctrl[I_B] = req.b ?? 0;
  ctrl[I_C] = req.c ?? 0;
  if (req.payload) {
    data.set(req.payload, 0);
    ctrl[I_LEN] = req.payload.length;
  } else {
    ctrl[I_LEN] = 0;
  }
  Atomics.store(ctrl, I_TURN, TURN_SERVICER);
}

export function _decodeResponse(sab: SharedArrayBuffer): { status: number; bytes: Uint8Array } {
  const { ctrl, data } = viewsOf(sab);
  const status = requiredAt(ctrl, I_STATUS, "Winsock response status");
  const length = requiredAt(ctrl, I_LEN, "Winsock response length");
  return { status, bytes: data.slice(0, length) };
}
