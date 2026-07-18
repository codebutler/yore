// wisp-client.ts — a Wisp v1 client that multiplexes TCP and UDP streams over
// one WebSocket to a third-party Wisp gateway. Pure byte-exact frame codecs
// (encode*/parseWispFrame) sit at the top and are headless-testable on their
// own; the WispClient class wires them to an injectable socket, tracks per-
// stream flow control (the CONTINUE window), and reconnects on drop.
//
// The WebSocket is the ONLY DOM/network dependency, and it is touched only at
// runtime (inside the default connect factory / a live client), never at module
// load — so `bun test` imports this module and drives it with a fake socket.
//
// Wisp v1 wire format (https://github.com/MercuryWorkshop/wisp-protocol):
//   every packet = [type u8][streamId u32-le][payload…]
//     CONNECT  0x01  [streamType u8][port u16-le][hostname bytes]   (streamType TCP 0x01 / UDP 0x02)
//     DATA     0x02  [bytes]
//     CONTINUE 0x03  [bufferRemaining u32-le]        server→client flow control
//     CLOSE    0x04  [reason u8]
//     PROTOEXT 0x05  …                               v2 upgrade offer (ignored by a v1 client)
//
// Framing ported from v86 (BSD-2-Clause) src/browser/wisp_network.js
// (WispNetworkAdapter). Added over upstream: UDP stream type, correct per-
// stream flow control (upstream shared one global buffer), a clean stream API,
// and stream teardown on socket drop. See ./PORT.md.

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

export interface WispClientOptions {
  url: string;
  /** Socket factory — defaults to a real WebSocket. Injected as a fake in tests. */
  connect?: (url: string) => WispSocket;
  reconnectMs?: number;
  initialBuffer?: number;
  timers?: WispTimers;
  /** Notified when the socket connects (true) or drops (false) — lets the UI
   *  reflect connection state, which flips asynchronously after open(). */
  onReady?: (ready: boolean) => void;
}

const defaultTimers: WispTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h),
};

function browserWebSocket(url: string): WispSocket {
  const ws = new WebSocket(url.replace(/^wisp:\/\//, "ws://").replace(/^wisps:\/\//, "wss://"));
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
    send: (data) => ws.send(data as unknown as ArrayBufferView<ArrayBuffer>),
    close: () => ws.close(),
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

export class WispClient {
  private url: string;
  private connectFn: (url: string) => WispSocket;
  private reconnectMs: number;
  private initialBuffer: number;
  private timers: WispTimers;

  private socket: WispSocket | null = null;
  private ready = false;
  private outbox: Uint8Array[] = []; // frames queued until the socket opens
  private streams = new Map<number, Stream>();
  private lastStream = 1; // stream 0 is the reserved control stream
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  private onReadyCb: ((ready: boolean) => void) | null;

  constructor(opts: WispClientOptions) {
    this.url = opts.url;
    this.connectFn = opts.connect ?? browserWebSocket;
    this.reconnectMs = opts.reconnectMs ?? DEFAULT_RECONNECT_MS;
    this.initialBuffer = opts.initialBuffer ?? DEFAULT_INITIAL_BUFFER;
    this.timers = opts.timers ?? defaultTimers;
    this.onReadyCb = opts.onReady ?? null;
    this.registerSocket();
  }

  get connected(): boolean {
    return this.ready;
  }

  /** Open a new multiplexed stream to host:port. CONNECT is sent immediately. */
  open(streamType: WispStreamType, host: string, port: number): WispStream {
    const id = this.lastStream++;
    const typeByte = streamType === "udp" ? WISP_STREAM_TYPE.UDP : WISP_STREAM_TYPE.TCP;
    const stream = new Stream(this, id, typeByte, this.initialBuffer);
    this.streams.set(id, stream);
    // CONNECT is not flow-controlled — only DATA is.
    dbg("wisp CONNECT", streamType, `${host}:${port}`, "stream", id, "ready?", this.ready);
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
      stream.congestion--;
      this.rawSend(encodeData(stream.streamId, stream.queue.shift()!));
    }
  }

  // --- internal: socket lifecycle --------------------------------------------

  private registerSocket(): void {
    const socket = this.connectFn(this.url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.ready = false;

    socket.onopen = () => {
      this.ready = true;
      const pending = this.outbox;
      this.outbox = [];
      dbg("wisp socket open", this.url, "flushing", pending.length, "queued frame(s)");
      for (const frame of pending) socket.send(frame);
      this.onReadyCb?.(true);
    };
    socket.onmessage = (ev) => this.onFrame(new Uint8Array(ev.data));
    socket.onclose = () => this.onSocketClosed();
    socket.onerror = () => {
      // A socket error is followed by a close event; handle teardown there.
    };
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
      this.reconnectTimer = this.timers.set(() => {
        this.reconnectTimer = null;
        if (!this.destroyed) this.registerSocket();
      }, this.reconnectMs);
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
      case WISP_TYPE.DATA: {
        const stream = this.streams.get(msg.streamId);
        stream?.onData?.(msg.data ?? new Uint8Array(0));
        break;
      }
      case WISP_TYPE.CONTINUE: {
        if (msg.streamId === 0) {
          // The initial window advertised for future streams.
          dbg("wisp <- CONTINUE stream 0 (initial window)", msg.bufferRemaining);
          this.initialBuffer = msg.bufferRemaining ?? this.initialBuffer;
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
        const stream = this.streams.get(msg.streamId);
        if (stream && !stream.closed) {
          stream.closed = true;
          stream.onClose?.(msg.reason ?? WISP_CLOSE.VOLUNTARY);
        }
        this.streams.delete(msg.streamId);
        break;
      }
      default:
        // PROTOEXT (v2 upgrade offer) is ignored by this v1 client; v2 lands in Phase 2.
        break;
    }
  }
}
