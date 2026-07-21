// wan.ts — the wan0 uplink interface. It owns the glue between the lwIP bridge
// tap (dedicated, outside the guest pool), the userspace slirp terminator, the
// UDP conntrack, and the Wisp client: guest frames off the tap are terminated
// and re-originated as Wisp streams to a third-party gateway, and stream data
// flows back onto the tap. Also exposes queryUdp() — a one-shot host-initiated
// UDP request used by the DNS forwarder (task 1.6).
//
// The WebSocket lives inside the Wisp client, so wan.ts itself has no DOM
// dependency and stays headless-testable with a fake tap + fake client. See
// ./PORT.md.

import { Slirp, type WanCtx, type TCPConnection, type UdpDatagram } from "./slirp.ts";
import { UdpConntrack } from "./udp.ts";
import { dbg, wanDebugEnabled } from "./debug.ts";

/** Cheap L2/L3/L4 summary of a frame the wan tap received (guest → wan). Only
 *  built when wanDebug is on — traces whether a guest's off-LAN SYN actually
 *  reaches the slirp (vs. dying in the bridge before it). */
function wanRxSummary(f: Uint8Array): string {
  if (f.length < 14) return `${f.length}B`;
  const dmac = Array.from(f.subarray(0, 6), (b) => b.toString(16).padStart(2, "0")).join(":");
  const et = (f[12] << 8) | f[13];
  if (et === 0x0806) return `ARP → dmac ${dmac}`;
  if (et !== 0x0800) return `0x${et.toString(16)} → dmac ${dmac}`;
  const proto = f[14 + 9];
  const dip = `${f[14 + 16]}.${f[14 + 17]}.${f[14 + 18]}.${f[14 + 19]}`;
  const l4 = 14 + (f[14] & 0x0f) * 4;
  if (proto === 6 || proto === 17) {
    const dp = (f[l4 + 2] << 8) | f[l4 + 3];
    const flags = proto === 6 ? ` flags 0x${f[l4 + 13].toString(16)}` : "";
    return `${proto === 6 ? "TCP" : "UDP"} → ${dip}:${dp}${flags} dmac ${dmac}`;
  }
  return `proto ${proto} → ${dip} dmac ${dmac}`;
}
import {
  WispClient,
  WISP_CLOSE,
  type WispStream,
  type WispStreamType,
  type WispClientOptions,
} from "./wisp-client.ts";
import type { HostSocket } from "../host-socket.ts";

const DEFAULT_REAP_MS = 15000;

/** A pair of ethernet-frame streams — the lwIP bridge tap wan0 attaches to. */
export interface WanTap {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface WanConfig {
  /** Wisp endpoint, e.g. "wss://wisp.mercurywork.shop/". */
  url: string;
  /** Wisp protocol version to negotiate (2 → INFO/PROTOEXT handshake). Default 1. */
  wispVersion?: 1 | 2;
  /** Credentials for the v2 password-auth extension (auth providers). */
  auth?: { username: string; password: string };
  routerMac: Uint8Array;
  routerIp: Uint8Array;
  mtu?: number;
  reconnectMs?: number;
  idleMs?: number;
  /** The guest LAN subnet — traffic to it (or its broadcast) is not uplinked. */
  lan?: { network: Uint8Array; mask: Uint8Array };
  /** Called when the uplink connects/drops so the UI can refresh its status
   *  (connection state flips asynchronously after enableWan returns). */
  onStatusChange?: () => void;
}

/** The subset of WispClient wan.ts drives — swapped for a fake in tests. */
export interface WispClientLike {
  open(streamType: WispStreamType, host: string, port: number): WispStream;
  destroy(): void;
  readonly connected: boolean;
}

export interface WanDeps {
  createClient?: (opts: WispClientOptions) => WispClientLike;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearInterval?: (handle: ReturnType<typeof setInterval>) => void;
}

export interface WanStatus {
  up: boolean;
  endpoint: string;
  connected: boolean;
  tcpFlows: number;
  udpFlows: number;
}

export interface WanHandle {
  disable(): void;
  status(): WanStatus;
  /** Host-initiated one-shot UDP request (needs a UDP-capable relay). */
  queryUdp(
    host: string,
    port: number,
    payload: Uint8Array,
    opts?: { timeoutMs?: number },
  ): Promise<Uint8Array | null>;
  /**
   * Host-initiated one-shot request over a Wisp TCP stream with DNS-over-TCP
   * framing (a 2-byte big-endian length prefix on the query and the reply).
   * Used for DNS forwarding so it works on TCP-only relays (e.g. Anura), where
   * UDP-over-Wisp isn't supported.
   */
  queryTcp(
    host: string,
    port: number,
    payload: Uint8Array,
    opts?: { timeoutMs?: number },
  ): Promise<Uint8Array | null>;
  /**
   * Open a full-duplex TCP stream to the internet over the Wisp uplink, adapted
   * to the callback-shaped HostSocket the app runtimes consume. This is the
   * off-LAN half of the vnet host-socket seam (js/vnet host-socket.ts) —
   * pc-app sockets (Wine winsock, Executor MacTCP) whose destination isn't on
   * the LAN land here. `host` may be a name; the relay does the real DNS. Wisp
   * has no connect-ack, so the stream is "open" optimistically — an unreachable
   * host surfaces later as onClose(true).
   */
  openTcp(host: string, port: number): HostSocket;
}

export function enableWan(tap: WanTap, cfg: WanConfig, deps: WanDeps = {}): WanHandle {
  const createClient = deps.createClient ?? ((opts) => new WispClient(opts));
  const setIntervalFn = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const clearIntervalFn = deps.clearInterval ?? ((h) => clearInterval(h));

  const client = createClient({
    url: cfg.url,
    wispVersion: cfg.wispVersion,
    auth: cfg.auth,
    reconnectMs: cfg.reconnectMs,
    onReady: () => cfg.onStatusChange?.(),
  });

  const writer = tap.writable.getWriter();
  let up = true;

  const ctx: WanCtx = {
    routerMac: cfg.routerMac,
    routerIp: cfg.routerIp,
    mtu: cfg.mtu,
    lan: cfg.lan,
    receive(frame) {
      // Fire-and-forget; small frames paced by TCP acks. Swallow write errors
      // (the tap may be tearing down).
      writer.write(frame).catch(() => {});
    },
    onTcpConnect(conn: TCPConnection, destIp, destPort) {
      dbg("tcp connect", `${destIp.join(".")}:${destPort}`);
      const stream = client.open("tcp", destIp.join("."), destPort);
      // Guest → internet.
      conn.onData = (data) => stream.send(data);
      conn.onShutdown = () => stream.close();
      conn.onClose = () => stream.close();
      // Internet → guest.
      stream.onData = (data) => conn.write(data);
      stream.onClose = () => conn.close();
      // Complete the handshake (registers the conn + sends SYN/ACK).
      conn.accept();
    },
    onUdpDatagram(dg: UdpDatagram) {
      conntrack.handle(dg);
    },
  };

  const slirp = new Slirp(ctx);
  const conntrack = new UdpConntrack({
    openUdpStream: (host, port) => client.open("udp", host, port),
    deliverReply: (dg, data) => slirp.deliverUdp(dg, data),
    now: deps.now,
    idleMs: cfg.idleMs,
  });

  // Pump the tap: every guest frame goes through the terminator.
  const reader = tap.readable.getReader();
  const pump = async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          if (wanDebugEnabled()) dbg("wan tap rx", wanRxSummary(value));
          slirp.handleFrame(value);
        }
      }
    } catch {
      // reader cancelled on disable, or the tap errored — either way, stop.
    }
  };
  void pump();

  const reapMs = Math.max(1000, Math.floor((cfg.idleMs ?? 30000) / 2)) || DEFAULT_REAP_MS;
  const reapTimer = setIntervalFn(() => conntrack.reap(), reapMs);

  return {
    disable() {
      if (!up) return;
      up = false;
      clearIntervalFn(reapTimer);
      reader.cancel().catch(() => {});
      conntrack.clear();
      client.destroy();
      writer.releaseLock();
    },
    status() {
      return {
        up,
        endpoint: cfg.url,
        connected: client.connected,
        tcpFlows: slirp.tcpConn.size,
        udpFlows: conntrack.size,
      };
    },
    openTcp(host, port): HostSocket {
      const stream = client.open("tcp", host, port);
      const sock: HostSocket = {
        onData: null,
        onClose: null,
        send: (bytes) => stream.send(bytes),
        close: () => stream.close(),
      };
      stream.onData = (b) => sock.onData?.(new Uint8Array(b));
      // A non-voluntary Wisp close is a network reset → surface as error so the
      // consumer's recv returns a reset (WSAECONNRESET / MacTCP abort) rather
      // than a clean EOF. (Hoisted verbatim from Wine's old makeWispBackend.)
      stream.onClose = (reason) => sock.onClose?.(reason !== WISP_CLOSE.VOLUNTARY);
      return sock;
    },
    queryUdp(host, port, payload, { timeoutMs = 5000 }: { timeoutMs?: number } = {}) {
      return new Promise<Uint8Array | null>((resolve) => {
        dbg("queryUdp open", `${host}:${port}`, "connected?", client.connected);
        const stream = client.open("udp", host, port);
        let done = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (result: Uint8Array | null) => {
          if (done) return;
          done = true;
          if (timer !== null) clearTimeout(timer);
          stream.close();
          dbg("queryUdp done", `${host}:${port}`, result ? `${result.length}B` : "null");
          resolve(result);
        };
        stream.onData = (data) => finish(new Uint8Array(data));
        stream.onClose = () => finish(null);
        timer = setTimeout(() => finish(null), timeoutMs);
        stream.send(payload);
      });
    },
    queryTcp(host, port, payload, { timeoutMs = 5000 }: { timeoutMs?: number } = {}) {
      return new Promise<Uint8Array | null>((resolve) => {
        dbg("queryTcp open", `${host}:${port}`, "connected?", client.connected);
        const stream = client.open("tcp", host, port);
        let done = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const chunks: Uint8Array[] = [];
        let total = 0;
        let expected = -1; // DNS-over-TCP message length, once the 2-byte prefix is in
        const finish = (result: Uint8Array | null) => {
          if (done) return;
          done = true;
          if (timer !== null) clearTimeout(timer);
          stream.close();
          dbg("queryTcp done", `${host}:${port}`, result ? `${result.length}B` : "null");
          resolve(result);
        };
        const joined = (): Uint8Array => {
          if (chunks.length === 1) return chunks[0];
          const out = new Uint8Array(total);
          let i = 0;
          for (const c of chunks) {
            out.set(c, i);
            i += c.length;
          }
          return out;
        };
        stream.onData = (data) => {
          chunks.push(data);
          total += data.length;
          if (expected < 0 && total >= 2) {
            const b = joined();
            expected = (b[0] << 8) | b[1];
          }
          if (expected >= 0 && total >= expected + 2) {
            finish(joined().subarray(2, 2 + expected));
          }
        };
        stream.onClose = () => finish(null);
        timer = setTimeout(() => finish(null), timeoutMs);
        // DNS-over-TCP: prefix the query with its 2-byte big-endian length.
        const framed = new Uint8Array(2 + payload.length);
        framed[0] = (payload.length >> 8) & 0xff;
        framed[1] = payload.length & 0xff;
        framed.set(payload, 2);
        stream.send(framed);
      });
    },
  };
}
