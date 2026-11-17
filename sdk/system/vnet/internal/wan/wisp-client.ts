// wisp-client.ts — a Wisp client that multiplexes TCP and UDP streams over one
// WebSocket to a third-party Wisp gateway. Speaks v1 and v2: pure byte-exact
// frame codecs (encode*/parseWispFrame + the v2 INFO/PROTOEXT codecs) sit at the
// top and are headless-testable on their own; the WispClient class wires them to
// an injectable socket, runs the v2 handshake when offered (falling back to v1),
// tracks per-stream flow control (the CONTINUE window), and reconnects on drop.
// A `lazy` client dials only when the first stream opens, and after a drop
// redials only if a stream is waiting, so a relay nobody uses is never contacted.
//
// The WebSocket is the ONLY DOM/network dependency, and it is touched only at
// runtime (inside the default connect factory / a live client), never at module
// load — so `bun test` imports this module and drives it with a fake socket.
//
// Wire format (https://github.com/MercuryWorkshop/wisp-protocol):
//   every packet = [type u8][streamId u32-le][payload…]
//     CONNECT  0x01  [streamType u8][port u16-le][hostname bytes]   (streamType TCP 0x01 / UDP 0x02)
//     DATA     0x02  [bytes]
//     CONTINUE 0x03  [bufferRemaining u32-le]        server→client flow control
//     CLOSE    0x04  [reason u8]
//     PROTOEXT 0x05  [major u8][minor u8][extension…]  v2 INFO packet (see below)
//
// Wisp v2 handshake (stream 0, https://github.com/MercuryWorkshop/wisp-protocol/tree/v2):
//   1. server → INFO (PROTOEXT 0x05): its version + supported extensions.
//   2. client → INFO: our version + the extensions we support (UDP; the
//      password-auth extension carrying credentials if the server asks for it).
//   3. server → CONTINUE on stream 0 (accept, with the initial window) or CLOSE
//      on stream 0 (reject). If the FIRST frame is a CONTINUE instead of an INFO,
//      the server is v1 and the handshake is skipped.
//   v2 is opted into by presenting a (non-empty, value-unspecified)
//   Sec-WebSocket-Protocol; a v1 server ignores it and just sends CONTINUE first.
//   Extension entry = [id u8][payloadLen u32-le][payload]; UDP=0x01 (no payload),
//   password-auth=0x02 (server: [required u8]; client: [userLen u8][user][pass]),
//   MOTD=0x04 (server: utf-8 string).
//
// Framing ported from v86 (BSD-2-Clause) src/browser/wisp_network.js
// (WispNetworkAdapter). Added over upstream: UDP stream type, correct per-
// stream flow control (upstream shared one global buffer), a clean stream API,
// stream teardown on socket drop, and the whole v2 handshake. See ./PORT.md.

import { dbg } from "./debug.ts";

export const WISP_TYPE = {
  CONNECT: 0x01,
  DATA: 0x02,
  CONTINUE: 0x03,
  CLOSE: 0x04,
  PROTOEXT: 0x05,
} as const;

export const WISP_STREAM_TYPE = {
  TCP: 0x01,
  UDP: 0x02,
} as const;

/** Wisp v2 extension IDs (the ones we read/write). */
export const WISP_EXT = {
  UDP: 0x01,
  PASSWORD: 0x02,
  MOTD: 0x04,
} as const;

/** CLOSE reason codes we originate (superset lives in the Wisp spec). */
export const WISP_CLOSE = {
  VOLUNTARY: 0x02,
  NETWORK_ERROR: 0x03,
} as const;

const DEFAULT_INITIAL_BUFFER = 128; // window used until the server advertises one on stream 0
const DEFAULT_RECONNECT_MS = 10000;

// ---------------------------------------------------------------------------
// Pure frame codecs.
// ---------------------------------------------------------------------------

export function encodeConnect(
  streamId: number,
  streamType: number,
  host: string,
  port: number,
): Uint8Array {
  const hostBytes = new TextEncoder().encode(host);
  const frame = new Uint8Array(5 + 1 + 2 + hostBytes.length);
  const view = new DataView(frame.buffer);
  view.setUint8(0, WISP_TYPE.CONNECT);
  view.setUint32(1, streamId, true);
  view.setUint8(5, streamType);
  view.setUint16(6, port, true);
  frame.set(hostBytes, 8);
  return frame;
}

export function encodeData(streamId: number, data: Uint8Array): Uint8Array {
  const frame = new Uint8Array(5 + data.length);
  const view = new DataView(frame.buffer);
  view.setUint8(0, WISP_TYPE.DATA);
  view.setUint32(1, streamId, true);
  frame.set(data, 5);
  return frame;
}

export function encodeClose(streamId: number, reason: number): Uint8Array {
  const frame = new Uint8Array(6);
  const view = new DataView(frame.buffer);
  view.setUint8(0, WISP_TYPE.CLOSE);
  view.setUint32(1, streamId, true);
  view.setUint8(5, reason);
  return frame;
}

// --- v2 INFO / PROTOEXT codecs ---------------------------------------------

export interface WispExtension {
  id: number;
  payload: Uint8Array;
}

export interface WispInfo {
  major: number;
  minor: number;
  extensions: WispExtension[];
}

/** Encode an INFO (PROTOEXT 0x05) packet on stream 0: version + extensions. */
export function encodeInfo(major: number, minor: number, extensions: WispExtension[]): Uint8Array {
  let extLen = 0;
  for (const e of extensions) extLen += 1 + 4 + e.payload.length;
  const frame = new Uint8Array(5 + 2 + extLen);
  const view = new DataView(frame.buffer);
  view.setUint8(0, WISP_TYPE.PROTOEXT);
  view.setUint32(1, 0, true); // stream 0
  view.setUint8(5, major);
  view.setUint8(6, minor);
  let off = 7;
  for (const e of extensions) {
    view.setUint8(off, e.id);
    view.setUint32(off + 1, e.payload.length, true);
    frame.set(e.payload, off + 5);
    off += 5 + e.payload.length;
  }
  return frame;
}

/** Parse an INFO packet's version + extension list. A truncated trailing entry
 *  is dropped rather than throwing (defensive against a malformed server). */
export function parseInfo(frame: Uint8Array): WispInfo {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const major = view.getUint8(5);
  const minor = view.getUint8(6);
  const extensions: WispExtension[] = [];
  let off = 7;
  while (off + 5 <= frame.byteLength) {
    const id = view.getUint8(off);
    const len = view.getUint32(off + 1, true);
    if (off + 5 + len > frame.byteLength) break; // truncated entry
    extensions.push({ id, payload: frame.subarray(off + 5, off + 5 + len) });
    off += 5 + len;
  }
  return { major, minor, extensions };
}

/** Encode the password-auth extension's client payload: [userLen u8][user][pass]. */
export function encodePasswordAuth(username: string, password: string): Uint8Array {
  const user = new TextEncoder().encode(username);
  const pass = new TextEncoder().encode(password);
  const payload = new Uint8Array(1 + user.length + pass.length);
  payload[0] = user.length & 0xff; // username is bounded to 255 bytes by the u8 length
  payload.set(user, 1);
  payload.set(pass, 1 + user.length);
  return payload;
}

export interface WispIncoming {
  type: number;
  streamId: number;
  data?: Uint8Array;
  bufferRemaining?: number;
  reason?: number;
}

export function parseWispFrame(frame: Uint8Array): WispIncoming {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const type = view.getUint8(0);
  const streamId = view.getUint32(1, true);
  const out: WispIncoming = { type, streamId };
  switch (type) {
    case WISP_TYPE.DATA:
      out.data = frame.subarray(5);
      break;
    case WISP_TYPE.CONTINUE:
      out.bufferRemaining = view.getUint32(5, true);
      break;
    case WISP_TYPE.CLOSE:
      out.reason = view.getUint8(5);
      break;
    default:
      // CONNECT (client-only) / PROTOEXT (v2 offer) carry nothing we act on here.
      break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Client.
// ---------------------------------------------------------------------------

export type WispStreamType = "tcp" | "udp";

export interface WispStream {
  readonly streamId: number;
  send(data: Uint8Array): void;
  close(reason?: number): void;
  onData: ((data: Uint8Array) => void) | null;
  onClose: ((reason: number) => void) | null;
}

/** The transport surface the client drives — a structural subset of WebSocket. */
export interface WispSocket {
  binaryType: string;
  send(data: Uint8Array): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: ArrayBuffer }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

export interface WispTimers {
  set(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clear(handle: ReturnType<typeof setTimeout>): void;
}

/** Credentials for the v2 password-auth extension. */
export interface WispAuth {
  username: string;
  password: string;
}

export interface WispClientOptions {
  url: string;
  /** Socket factory — defaults to a real WebSocket. Injected as a fake in tests.
   *  `subprotocols` is passed to opt into Wisp v2 (its value is unspecified —
   *  it only has to be present). */
  connect?: (url: string, subprotocols?: string[]) => WispSocket;
  reconnectMs?: number;
  initialBuffer?: number;
  timers?: WispTimers;
  /** 2 → request the v2 handshake (present a subprotocol, expect a server INFO;
   *  still falls back to v1 if the server sends CONTINUE first). Default 1. */
  wispVersion?: 1 | 2;
  /** Credentials sent in the client INFO when the server offers/requires
   *  password auth (v2 only). */
  auth?: WispAuth;
  /** Notified when the uplink is ready (handshake complete, true) or drops
   *  (false) — lets the UI reflect connection state, which flips asynchronously
   *  after open(). */
  onReady?: (ready: boolean) => void;
  /** Dial on the first open() instead of at construction. After a drop the
   *  reconnect timer still gates redials (one per `reconnectMs`), but it only
   *  dials if a stream was opened meanwhile; otherwise the client goes idle. */
  lazy?: boolean;
  /** Notified whenever `phase` changes (see WispPhase). */
  onPhaseChange?: (phase: WispPhase) => void;
}

/**
 * Where the client's connection to the relay stands: `idle` (no socket and no
 * redial pending: a lazy client that has not dialed), `dialing` (a socket is
 * opening or handshaking), `ready` (streams flow), `waiting` (the socket
 * dropped; a redial is gated on the reconnect timer).
 */
export type WispPhase = "idle" | "dialing" | "ready" | "waiting";

const defaultTimers: WispTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => {
    clearTimeout(h);
  },
};

function browserWebSocket(url: string, subprotocols?: string[]): WispSocket {
  const wsUrl = url.replace(/^wisp:\/\//, "ws://").replace(/^wisps:\/\//, "wss://");
  const ws = subprotocols?.length ? new WebSocket(wsUrl, subprotocols) : new WebSocket(wsUrl);
  ws.binaryType = "arraybuffer";
  const sock: WispSocket = {
    get binaryType() {
      return ws.binaryType;
    },
    set binaryType(v: string) {
      ws.binaryType = v as BinaryType;
    },
    // Our frames are exact, fresh Uint8Arrays — send the bytes as-is. The cast
    // bridges the ArrayBufferLike↔ArrayBuffer generic gap in lib.dom's send().
    send: (data) => {
      ws.send(data as unknown as ArrayBufferView<ArrayBuffer>);
    },
    close: () => {
      ws.close();
    },
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  ws.onopen = () => sock.onopen?.();
  ws.onmessage = (ev) => sock.onmessage?.({ data: ev.data as ArrayBuffer });
  ws.onclose = () => sock.onclose?.();
  ws.onerror = () => sock.onerror?.();
  return sock;
}

class Stream implements WispStream {
  readonly streamId: number;
  readonly streamType: number;
  congestion: number;
  queue: Uint8Array[] = [];
  closed = false;
  onData: ((data: Uint8Array) => void) | null = null;
  onClose: ((reason: number) => void) | null = null;
  private client: WispClient;

  constructor(client: WispClient, streamId: number, streamType: number, congestion: number) {
    this.client = client;
    this.streamId = streamId;
    this.streamType = streamType;
    this.congestion = congestion;
  }

  send(data: Uint8Array): void {
    this.client._sendData(this, data);
  }

  close(reason: number = WISP_CLOSE.VOLUNTARY): void {
    this.client._closeStream(this, reason);
  }
}

/** The Sec-WebSocket-Protocol offered to opt into v2. The spec leaves the value
 *  unspecified (it only has to be present), so any non-empty token works. */
const WISP_V2_SUBPROTOCOL = "wisp-v2";

export class WispClient {
  private url: string;
  private connectFn: (url: string, subprotocols?: string[]) => WispSocket;
  private reconnectMs: number;
  private initialBuffer: number;
  private timers: WispTimers;
  private wispVersion: 1 | 2;
  private auth: WispAuth | null;

  private socket: WispSocket | null = null;
  private ready = false; // handshake complete — CONNECTs may flow
  private handshakeDone = false; // guards the one-time version detection per socket
  private negotiated: 1 | 2 | null = null; // actual protocol version once known
  private motd: string | null = null;
  private outbox: Uint8Array[] = []; // frames queued until the handshake completes
  private streams = new Map<number, Stream>();
  private lastStream = 1; // stream 0 is the reserved control stream
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private onReadyCb: ((ready: boolean) => void) | null;
  private lazy: boolean;
  private onPhaseCb: ((phase: WispPhase) => void) | null;
  private failedDial = false;

  constructor(opts: WispClientOptions) {
    this.url = opts.url;
    this.connectFn = opts.connect ?? browserWebSocket;
    this.reconnectMs = opts.reconnectMs ?? DEFAULT_RECONNECT_MS;
    this.initialBuffer = opts.initialBuffer ?? DEFAULT_INITIAL_BUFFER;
    this.timers = opts.timers ?? defaultTimers;
    this.wispVersion = opts.wispVersion ?? 1;
    this.auth = opts.auth ?? null;
    this.onReadyCb = opts.onReady ?? null;
    this.lazy = opts.lazy ?? false;
    this.onPhaseCb = opts.onPhaseChange ?? null;
    if (!this.lazy) this.registerSocket();
  }

  get connected(): boolean {
    return this.ready;
  }

  /** No socket open and no redial pending: a lazy client that has not dialed
   *  yet, or whose last socket dropped with nothing waiting. */
  get idle(): boolean {
    return this.socket === null && this.reconnectTimer === null;
  }

  /** Where the connection to the relay stands (see WispPhase). */
  get phase(): WispPhase {
    if (this.ready) return "ready";
    if (this.socket) return "dialing";
    return this.reconnectTimer === null ? "idle" : "waiting";
  }

  /** The last socket closed before its handshake finished: the relay could not
   *  be reached (or refused us). Cleared once a dial succeeds. */
  get dialFailed(): boolean {
    return this.failedDial;
  }

  /** The MOTD from a v2 server's INFO, if any. */
  get serverMotd(): string | null {
    return this.motd;
  }

  /** The negotiated protocol version once known (null before the first frame). */
  get protocolVersion(): 1 | 2 | null {
    return this.negotiated;
  }

  /** Open a new multiplexed stream to host:port. CONNECT is sent immediately. */
  open(streamType: WispStreamType, host: string, port: number): WispStream {
    const id = this.lastStream++;
    const typeByte = streamType === "udp" ? WISP_STREAM_TYPE.UDP : WISP_STREAM_TYPE.TCP;
    const stream = new Stream(this, id, typeByte, this.initialBuffer);
    this.streams.set(id, stream);
    if (this.lazy && this.idle && !this.destroyed) this.registerSocket();
    // CONNECT is not flow-controlled — only DATA is.
    dbg("wisp CONNECT", streamType, `${host}:${String(port)}`, "stream", id, "ready?", this.ready);
    this.rawSend(encodeConnect(id, typeByte, host, port));
    return stream;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) {
      this.timers.clear(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.teardownSocket();
    this.streams.clear();
  }

  // --- internal: flow control -------------------------------------------------

  _sendData(stream: Stream, data: Uint8Array): void {
    if (stream.closed) return;
    if (stream.congestion > 0) {
      stream.congestion--;
      this.rawSend(encodeData(stream.streamId, data));
    } else {
      // Window exhausted — buffer until a CONTINUE replenishes it. Copy: the
      // caller's view may alias a transient frame buffer.
      stream.queue.push(new Uint8Array(data));
    }
  }

  _closeStream(stream: Stream, reason: number): void {
    if (stream.closed) return;
    stream.closed = true;
    this.rawSend(encodeClose(stream.streamId, reason));
    this.streams.delete(stream.streamId);
  }

  private flushStream(stream: Stream): void {
    while (stream.queue.length && stream.congestion > 0) {
      const chunk = stream.queue.shift();
      if (!chunk) break;
      stream.congestion--;
      this.rawSend(encodeData(stream.streamId, chunk));
    }
  }

  // --- internal: socket lifecycle --------------------------------------------

  private registerSocket(): void {
    const subprotocols = this.wispVersion === 2 ? [WISP_V2_SUBPROTOCOL] : undefined;
    const socket = this.connectFn(this.url, subprotocols);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.ready = false;
    this.handshakeDone = false;
    this.negotiated = null;

    socket.onopen = () => {
      if (this.wispVersion === 2) {
        // Await the server's first frame: an INFO drives the v2 handshake; a
        // CONTINUE means the server is actually v1 (fall back).
        dbg("wisp socket open (v2 requested)", this.url, "awaiting server INFO");
        return;
      }
      // v1: ready to send immediately (v1 servers accept CONNECT before the
      // leading stream-0 CONTINUE). This is the proven Phase-1 path.
      this.negotiated = 1;
      this.markReady();
    };
    socket.onmessage = (ev) => {
      this.onFrame(new Uint8Array(ev.data));
    };
    socket.onclose = () => {
      this.onSocketClosed();
    };
    socket.onerror = () => {
      // A socket error is followed by a close event; handle teardown there.
    };
    this.onPhaseCb?.("dialing");
  }

  /** Handshake complete — flush queued CONNECTs and mark the uplink ready. */
  private markReady(): void {
    if (this.ready) return;
    this.ready = true;
    this.handshakeDone = true;
    const pending = this.outbox;
    this.outbox = [];
    dbg(
      "wisp ready",
      this.url,
      `v${String(this.negotiated ?? "?")}`,
      "flushing",
      pending.length,
      "queued frame(s)",
    );
    for (const frame of pending) this.socket?.send(frame);
    this.failedDial = false;
    this.onReadyCb?.(true);
    this.onPhaseCb?.("ready");
  }

  /** A v2 server INFO arrived — reply with our INFO (UDP + auth if asked). */
  private handleServerInfo(frame: Uint8Array): void {
    const info = parseInfo(frame);
    this.negotiated = 2;
    let authRequired = false;
    for (const ext of info.extensions) {
      if (ext.id === WISP_EXT.PASSWORD && ext.payload.length >= 1)
        authRequired = ext.payload[0] === 1;
      else if (ext.id === WISP_EXT.MOTD) this.motd = new TextDecoder().decode(ext.payload);
    }
    dbg(
      "wisp v2 server INFO",
      `v${String(info.major)}.${String(info.minor)}`,
      "exts",
      info.extensions.map((e) => e.id).join(","),
      "authRequired?",
      authRequired,
    );
    const exts: WispExtension[] = [{ id: WISP_EXT.UDP, payload: new Uint8Array(0) }];
    if (authRequired || this.auth) {
      if (!this.auth) {
        // Server demands auth but we have no credentials — tearing down the
        // socket surfaces the failure (and reconnects, unless destroyed).
        dbg("wisp v2: server requires auth but no credentials — closing");
        this.socket?.close();
        return;
      }
      exts.push({
        id: WISP_EXT.PASSWORD,
        payload: encodePasswordAuth(this.auth.username, this.auth.password),
      });
    }
    // The INFO reply must go out now, before ready is set — send it directly
    // (the socket is open) rather than through the ready-gated rawSend.
    this.socket?.send(encodeInfo(2, 0, exts));
    // Now await the server's stream-0 CONTINUE (accept) or CLOSE (reject).
  }

  private teardownSocket(): void {
    if (this.socket) {
      this.socket.onopen = null;
      this.socket.onmessage = null;
      this.socket.onclose = null;
      this.socket.onerror = null;
      try {
        this.socket.close();
      } catch {
        // already closing
      }
      this.socket = null;
    }
    this.ready = false;
  }

  private onSocketClosed(): void {
    const wasReady = this.ready;
    dbg("wisp socket closed", this.url, "wasReady?", wasReady, "reconnect?", !this.destroyed);
    this.ready = false;
    this.socket = null;
    if (!wasReady) this.failedDial = true;
    if (wasReady) this.onReadyCb?.(false);
    // Every stream is gone server-side — fail them so the terminator resets the
    // matching guest flows, then clear and (unless destroyed) reconnect.
    for (const stream of this.streams.values()) {
      if (!stream.closed) {
        stream.closed = true;
        stream.onClose?.(WISP_CLOSE.NETWORK_ERROR);
      }
    }
    this.streams.clear();
    this.outbox = [];
    if (!this.destroyed) {
      // Lazy: streams opened while the timer runs queue their frames (open()
      // does not dial while a redial is pending), so a guest retrying against
      // an unreachable relay costs one dial per reconnectMs, not one per stream.
      this.reconnectTimer = this.timers.set(() => {
        this.reconnectTimer = null;
        if (this.destroyed) return;
        if (!this.lazy || this.streams.size > 0) this.registerSocket();
        else {
          this.outbox = []; // only frames of streams already closed
          this.onPhaseCb?.("idle");
        }
      }, this.reconnectMs);
      this.onPhaseCb?.("waiting");
    }
  }

  private rawSend(frame: Uint8Array): void {
    if (this.ready && this.socket) {
      this.socket.send(frame);
    } else {
      this.outbox.push(frame);
    }
  }

  private onFrame(frame: Uint8Array): void {
    const msg = parseWispFrame(frame);
    switch (msg.type) {
      case WISP_TYPE.PROTOEXT: {
        // A v2 server INFO on stream 0 opens the handshake (only meaningful once,
        // before it completes).
        if (msg.streamId === 0 && !this.handshakeDone) this.handleServerInfo(frame);
        break;
      }
      case WISP_TYPE.DATA: {
        const stream = this.streams.get(msg.streamId);
        stream?.onData?.(msg.data ?? new Uint8Array(0));
        break;
      }
      case WISP_TYPE.CONTINUE: {
        if (msg.streamId === 0) {
          // The initial window advertised for future streams. The FIRST stream-0
          // CONTINUE also completes the handshake: for a v1 server it is the
          // opening frame; for a v2 server it is the accept after our INFO reply.
          dbg("wisp <- CONTINUE stream 0 (initial window)", msg.bufferRemaining);
          this.initialBuffer = msg.bufferRemaining ?? this.initialBuffer;
          if (!this.handshakeDone) {
            this.negotiated = this.negotiated ?? 1;
            this.markReady();
          }
        } else {
          const stream = this.streams.get(msg.streamId);
          if (stream) {
            stream.congestion = msg.bufferRemaining ?? stream.congestion;
            this.flushStream(stream);
          }
        }
        break;
      }
      case WISP_TYPE.CLOSE: {
        dbg("wisp <- CLOSE stream", msg.streamId, "reason", msg.reason);
        if (msg.streamId === 0) {
          // A stream-0 CLOSE is a connection-level rejection (e.g. bad auth).
          // Drop the socket; onclose reconnects unless we've been destroyed.
          dbg("wisp: server rejected connection (stream-0 CLOSE)", "reason", msg.reason);
          this.socket?.close();
          break;
        }
        const stream = this.streams.get(msg.streamId);
        if (stream && !stream.closed) {
          stream.closed = true;
          stream.onClose?.(msg.reason ?? WISP_CLOSE.VOLUNTARY);
        }
        this.streams.delete(msg.streamId);
        break;
      }
      default:
        break;
    }
  }
}
