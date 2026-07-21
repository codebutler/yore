// wan.ts — the wan0 uplink interface. It owns the glue between the lwIP L3 TUN
// (wan0 — a routed interface, NOT a bridge port), the userspace slirp
// terminator, the UDP conntrack, and the Wisp client: the guest's off-LAN IP
// packets, which lwIP FORWARDS out the TUN, are terminated and re-originated as
// Wisp streams to a third-party gateway, and stream data flows back onto the
// TUN (lwIP routes it back through the bridge to the guest). Also exposes
// queryUdp()/queryTcp() — one-shot host-initiated requests used by the DNS
// forwarder, and openTcp() for the pc host-socket seam (Wine/Executor).
//
// L3↔L2 shim: the TUN carries RAW IP (no ethernet), but the slirp is a v86 port
// that speaks ethernet frames. Rather than fork its battle-tested TCP state
// machine, wan.ts wraps each inbound IP packet in a synthetic ethernet header
// (router MAC → a stub guest MAC) before handing it to the slirp, and strips
// the 14-byte header off every frame the slirp emits before writing raw IP back
// to the TUN. The synthetic MACs are internal and never leave wan.ts — lwIP
// re-ARPs for the real guest by IP on the return path (the slirp keys flows by
// IP tuple, so one stub guest MAC serves every guest). The slirp's ARP
// responder and on-LAN filter are inert on this path (only off-LAN unicast that
// lwIP already routed ever arrives). Why gateway termination and not a bridged
// slirp tap: the vendored tcpip.js bridge does not switch unicast tap→tap, so a
// slirp on a separate tap could never receive guest frames (pc#714).
//
// The WebSocket lives inside the Wisp client, so wan.ts itself has no DOM
// dependency and stays headless-testable with a fake TUN + fake client. See
// ./PORT.md.

import { Slirp, type WanCtx, type TCPConnection, type UdpDatagram } from "./slirp.ts";
import { UdpConntrack } from "./udp.ts";
import { dbg, wanDebugEnabled } from "./debug.ts";

// The synthetic guest source MAC for the L3→L2 wrap (see the header note). It
// never reaches the wire — the slirp echoes it into replies, which are then
// stripped back to raw IP. Any stable value works; flows are keyed by IP tuple.
const STUB_GUEST_MAC = new Uint8Array([0x52, 0x54, 0x00, 0xcb, 0x02, 0x00]);
const ETH_IPV4 = [0x08, 0x00];

/** Cheap L3/L4 summary of a raw IP packet lwIP forwarded out the TUN (guest →
 *  wan). Only built when wanDebug is on — traces whether a guest's off-LAN SYN
 *  actually reaches the slirp. */
function wanRxSummary(ip: Uint8Array): string {
  if (ip.length < 20) return `${ip.length}B`;
  const proto = ip[9];
  const dip = `${ip[16]}.${ip[17]}.${ip[18]}.${ip[19]}`;
  const l4 = (ip[0] & 0x0f) * 4;
  if (proto === 6 || proto === 17) {
    const dp = (ip[l4 + 2] << 8) | ip[l4 + 3];
    const flags = proto === 6 ? ` flags 0x${ip[l4 + 13].toString(16)}` : "";
    return `${proto === 6 ? "TCP" : "UDP"} → ${dip}:${dp}${flags}`;
  }
  return `proto ${proto} → ${dip}`;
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

/** A pair of raw-IP-packet streams — the lwIP L3 TUN (wan0) wan0 attaches to.
 *  readable = packets lwIP forwarded off-LAN; writable = replies to route back. */
export interface WanTun {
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

/** Wrap a raw IP packet in a synthetic ethernet header for the slirp: the guest
 *  is the frame source (its MAC is stripped again on the way out), so
 *  dst = router MAC, src = the stub guest MAC. */
function wrapIp(routerMac: Uint8Array, ip: Uint8Array): Uint8Array {
  const frame = new Uint8Array(14 + ip.length);
  frame.set(routerMac, 0);
  frame.set(STUB_GUEST_MAC, 6);
  frame[12] = ETH_IPV4[0];
  frame[13] = ETH_IPV4[1];
  frame.set(ip, 14);
  return frame;
}

export function enableWan(tun: WanTun, cfg: WanConfig, deps: WanDeps = {}): WanHandle {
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

  const writer = tun.writable.getWriter();
  let up = true;

  const ctx: WanCtx = {
    routerMac: cfg.routerMac,
    routerIp: cfg.routerIp,
    mtu: cfg.mtu,
    lan: cfg.lan,
    receive(frame) {
      // The slirp emits ethernet; strip the synthetic 14-byte header back to
      // raw IP for the L3 TUN. Fire-and-forget; small frames paced by TCP acks.
      // Swallow write errors (the TUN may be tearing down).
      writer.write(frame.subarray(14)).catch(() => {});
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

  // Pump the TUN: every off-LAN IP packet lwIP forwards goes through the
  // terminator, wrapped in synthetic ethernet so the slirp can parse it.
  const reader = tun.readable.getReader();
  const pump = async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          if (wanDebugEnabled()) dbg("wan tun rx", wanRxSummary(value));
          slirp.handleFrame(wrapIp(cfg.routerMac, value));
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
