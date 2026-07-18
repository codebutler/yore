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
import { dbg } from "./debug.ts";
import {
  WispClient,
  type WispStream,
  type WispStreamType,
  type WispClientOptions,
} from "./wisp-client.ts";

const DEFAULT_REAP_MS = 15000;

/** A pair of ethernet-frame streams — the lwIP bridge tap wan0 attaches to. */
export interface WanTap {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface WanConfig {
  /** Wisp endpoint, e.g. "wss://wisp.mercurywork.shop/". */
  url: string;
  routerMac: Uint8Array;
  routerIp: Uint8Array;
  mtu?: number;
  reconnectMs?: number;
  idleMs?: number;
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
  /** Host-initiated one-shot UDP request (used for DNS-over-Wisp). */
  queryUdp(
    host: string,
    port: number,
    payload: Uint8Array,
    opts?: { timeoutMs?: number },
  ): Promise<Uint8Array | null>;
}

export function enableWan(tap: WanTap, cfg: WanConfig, deps: WanDeps = {}): WanHandle {
  const createClient = deps.createClient ?? ((opts) => new WispClient(opts));
  const setIntervalFn = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const clearIntervalFn = deps.clearInterval ?? ((h) => clearInterval(h));

  const client = createClient({
    url: cfg.url,
    reconnectMs: cfg.reconnectMs,
    onReady: () => cfg.onStatusChange?.(),
  });

  const writer = tap.writable.getWriter();
  let up = true;

  const ctx: WanCtx = {
    routerMac: cfg.routerMac,
    routerIp: cfg.routerIp,
    mtu: cfg.mtu,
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
        if (value) slirp.handleFrame(value);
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
  };
}
