// wan.ts — the wan0 uplink interface. It owns the glue between the lwIP L3 TUN
// (wan0 — a routed interface, NOT a bridge port), the userspace slirp
// terminator, the UDP conntrack, and the Wisp client: the guest's off-LAN IP
// packets, which lwIP FORWARDS out the TUN, are terminated and re-originated as
// Wisp streams to a third-party gateway, and stream data flows back onto the
// TUN (lwIP routes it back through the bridge to the guest).
//
// This handle exposes ONLY disable()/status() — it has no host-initiated query
// or egress method at all. EVERY byte the desktop sends externally, DNS
// included, originates as a real IP packet in the stack (stack.tcp.connect /
// stack.udp.open) that lwIP forwards out wan0 to this terminator; nothing opens
// a Wisp stream directly. So the terminator is the ONE external Wisp route for
// every consumer — guests, Wine/Executor/curl host sockets, and the gateway's
// own DNS forwarder alike (pc#714, and the DNS-through-stack follow-up).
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
// slirp tap (pc#714): that slirp answered as its tap's OWN hardware address, and
// lwIP's bridge hands a unicast for any port's own address to the CPU by design
// (bridgeif_is_local_mac), so it never received guest frames. Terminating at the
// gateway also keeps egress L3: one routed TUN, no extra bridge port.
//
// The WebSocket lives inside the Wisp client, so wan.ts itself has no DOM
// dependency and stays headless-testable with a fake TUN + fake client. See
// ./PORT.md.

import { Slirp, type WanCtx, type TCPConnection, type UdpDatagram } from "./slirp.ts";
import { UdpConntrack } from "./udp.ts";
import { dbg, wanDebugEnabled, tcpSynDetail } from "./debug.ts";
import { formatIp, ETHERTYPE_IPV4, ETHERTYPE_IPV6 } from "./codecs.ts";

// The synthetic guest source MAC for the L3→L2 wrap (see the header note). It
// never reaches the wire — the slirp echoes it into replies, which are then
// stripped back to raw IP. Any stable value works; flows are keyed by IP tuple.
const STUB_GUEST_MAC = new Uint8Array([0x52, 0x54, 0x00, 0xcb, 0x02, 0x00]);

function byteAt(bytes: Uint8Array, offset: number): number {
  const byte = bytes[offset];
  if (byte === undefined) throw new RangeError(`IP packet byte ${String(offset)} is missing`);
  return byte;
}

/** Cheap L3/L4 summary of a raw IP packet lwIP forwarded out the TUN (guest →
 *  wan). Only built when wanDebug is on — traces whether a guest's off-LAN SYN
 *  actually reaches the slirp. */
function wanRxSummary(ip: Uint8Array): string {
  if (ip.length < 1) return `${String(ip.length)}B`;
  const version = byteAt(ip, 0) >> 4;
  if (version === 6) {
    if (ip.length < 40) return `IPv6 ${String(ip.length)}B`;
    const next = byteAt(ip, 6);
    const dip = formatIp(ip.subarray(24, 40));
    const l4 = 40;
    if ((next === 6 || next === 17) && ip.length >= l4 + 4) {
      const dp = (byteAt(ip, l4 + 2) << 8) | byteAt(ip, l4 + 3);
      const flags =
        next === 6 && ip.length > l4 + 13 ? ` flags 0x${byteAt(ip, l4 + 13).toString(16)}` : "";
      return `${next === 6 ? "TCP6" : "UDP6"} → [${dip}]:${String(dp)}${flags}`;
    }
    return `IPv6 next ${String(next)} → [${dip}]`;
  }
  if (ip.length < 20) return `${String(ip.length)}B`;
  const proto = byteAt(ip, 9);
  const dip = `${String(byteAt(ip, 16))}.${String(byteAt(ip, 17))}.${String(byteAt(ip, 18))}.${String(byteAt(ip, 19))}`;
  const l4 = (byteAt(ip, 0) & 0x0f) * 4;
  if (proto === 6 || proto === 17) {
    if (ip.length < l4 + (proto === 6 ? 14 : 4)) return `proto ${String(proto)} → ${dip}`;
    const dp = (byteAt(ip, l4 + 2) << 8) | byteAt(ip, l4 + 3);
    const flags = proto === 6 ? ` flags 0x${byteAt(ip, l4 + 13).toString(16)}` : "";
    return `${proto === 6 ? "TCP" : "UDP"} → ${dip}:${String(dp)}${flags}`;
  }
  return `proto ${String(proto)} → ${dip}`;
}
import {
  WispClient,
  type WispStream,
  type WispStreamType,
  type WispClientOptions,
  type WispPhase,
} from "./wisp-client.ts";

const DEFAULT_IDLE_MS = 30000;

/** A pair of raw-IP-packet streams — the lwIP L3 TUN (wan0) wan0 attaches to.
 *  readable = packets lwIP forwarded off-LAN; writable = replies to route back. */
export interface WanTun {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}

export interface WanConfig {
  /** Wisp endpoint, e.g. "wss://wisp.mercurywork.shop/". */
  url: string;
  /** The relay's name as the user picked it ("Mercury (demo)"). */
  label?: string;
  /** Wisp protocol version to negotiate (2 → INFO/PROTOEXT handshake). Default 1. */
  wispVersion?: 1 | 2;
  /** Credentials for the v2 password-auth extension (auth providers). */
  auth?: { username: string; password: string };
  routerMac: Uint8Array;
  routerIp: Uint8Array;
  /** Optional IPv6 router address (enables NDP + IPv6 TCP/UDP termination). */
  routerIp6?: Uint8Array;
  mtu?: number;
  reconnectMs?: number;
  idleMs?: number;
  /** The guest LAN subnet — traffic to it (or its broadcast) is not uplinked. */
  lan?: { network: Uint8Array; mask: Uint8Array };
  /** Optional IPv6 LAN prefix — destinations inside it stay local. */
  lan6?: { network: Uint8Array; prefixLen: number };
  /** Called when the uplink connects/drops so the UI can refresh its status
   *  (connection state flips asynchronously after enableWan returns). */
  onStatusChange?: () => void;
}

/** The subset of WispClient wan.ts drives — swapped for a fake in tests. */
export interface WispClientLike {
  open(streamType: WispStreamType, host: string, port: number): WispStream;
  destroy(): void;
  readonly connected: boolean;
  readonly phase: WispPhase;
  readonly dialFailed: boolean;
}

/** Browser and deterministic test hosts use numeric timer handles. */
type WanTimer = number | ReturnType<typeof setInterval>;

export interface WanDeps {
  createClient?: (opts: WispClientOptions) => WispClientLike;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => WanTimer;
  clearInterval?: (handle: WanTimer) => void;
}

export interface WanStatus {
  up: boolean;
  endpoint: string;
  /** The relay's name as the user picked it. */
  label: string;
  connected: boolean;
  /** The relay connection: `idle` until a guest first goes off-LAN, then
   *  `dialing`, `ready`, or `waiting` to redial after a drop. */
  phase: WispPhase;
  /** The last dial could not reach the relay (cleared once one succeeds). */
  dialFailed: boolean;
  tcpFlows: number;
  udpFlows: number;
}

export interface WanHandle {
  disable(): void;
  status(): WanStatus;
}

/** Wrap a raw IP packet in a synthetic ethernet header for the slirp: the guest
 *  is the frame source (its MAC is stripped again on the way out), so
 *  dst = router MAC, src = the stub guest MAC. Ethertype follows the IP version
 *  nibble so IPv6 packets keep ethertype 0x86DD. */
/** Wrap raw IP in a synthetic ethernet header for the slirp (exported for yore6 sink). */
export function wrapIp(routerMac: Uint8Array, ip: Uint8Array): Uint8Array {
  const frame = new Uint8Array(14 + ip.length);
  frame.set(routerMac, 0);
  frame.set(STUB_GUEST_MAC, 6);
  const firstByte = ip[0];
  const ethertype =
    firstByte !== undefined && firstByte >> 4 === 6 ? ETHERTYPE_IPV6 : ETHERTYPE_IPV4;
  frame[12] = ethertype >> 8;
  frame[13] = ethertype & 0xff;
  frame.set(ip, 14);
  return frame;
}

export function enableWan(tun: WanTun, cfg: WanConfig, deps: WanDeps = {}): WanHandle {
  const createClient = deps.createClient ?? ((opts) => new WispClient(opts));
  const setIntervalFn = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const clearIntervalFn =
    deps.clearInterval ??
    ((h) => {
      clearInterval(h);
    });

  const client = createClient({
    url: cfg.url,
    wispVersion: cfg.wispVersion,
    auth: cfg.auth,
    reconnectMs: cfg.reconnectMs,
    onPhaseChange: () => cfg.onStatusChange?.(),
    // The uplink is on by default, so the relay is dialed only when a guest
    // actually sends something off-LAN — a boot never contacts it otherwise.
    lazy: true,
  });

  const writer = tun.writable.getWriter();
  const now = deps.now ?? Date.now;
  const idleMs = cfg.idleMs ?? DEFAULT_IDLE_MS;
  const halfClosed = new Map<WispStream, { conn: TCPConnection; lastActivity: number }>();
  let up = true;

  const ctx: WanCtx = {
    routerMac: cfg.routerMac,
    routerIp: cfg.routerIp,
    routerIp6: cfg.routerIp6,
    mtu: cfg.mtu,
    lan: cfg.lan,
    lan6: cfg.lan6,
    receive(frame) {
      // The slirp emits ethernet; strip the synthetic 14-byte header back to
      // raw IP for the L3 TUN. Fire-and-forget; small frames paced by TCP acks.
      // Swallow write errors (the TUN may be tearing down).
      // The RETURN direction (wan → guest): every SYN/ACK, data segment, and RST
      // the slirp sends back, which lwIP then forwards across the bridge to the
      // guest. Trace it so a guest connect that never completes can be localized
      // (does the SYN/ACK even leave here?).
      if (wanDebugEnabled()) {
        const ip = frame.subarray(14);
        dbg("wan tun tx", wanRxSummary(ip));
        // A SYN/ACK is the frame a guest connect hinges on; dump its checksums +
        // seq/ack so a rejected-handshake (e.g. the pc#714 zeroed-checksum bug)
        // can be diagnosed offline from one capture.
        const syn = tcpSynDetail(ip);
        if (syn) dbg("wan tun tx", syn);
      }
      writer.write(frame.subarray(14)).catch(() => {});
    },
    onTcpConnect(conn: TCPConnection, destIp, destPort) {
      const host = formatIp(destIp);
      const dest = `${host}:${String(destPort)}`;
      dbg("tcp connect", dest, "connected?", client.connected);
      const stream = client.open("tcp", host, destPort);
      // Guest → internet.
      conn.onData = (data) => {
        stream.send(data);
      };
      conn.onShutdown = () => {
        // Wisp CLOSE tears down both directions. Keep receiving after guest FIN
        // until the relay closes or the half-closed flow goes idle.
        halfClosed.set(stream, { conn, lastActivity: now() });
      };
      conn.onClose = () => {
        halfClosed.delete(stream);
        stream.close();
      };
      // Internet → guest.
      stream.onData = (data) => {
        const flow = halfClosed.get(stream);
        if (flow) flow.lastActivity = now();
        if (wanDebugEnabled()) dbg("wisp→guest", dest, `${String(data.length)}B`);
        conn.write(data);
      };
      stream.onClose = (reason?: unknown) => {
        halfClosed.delete(stream);
        // A Wisp close before the guest ever completes its handshake is the
        // tell-tale for a relay that couldn't reach the destination (the guest
        // then sees a reset / failed connect).
        if (wanDebugEnabled()) dbg("wisp closed", dest, "reason", reason);
        conn.close();
      };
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
    deliverReply: (dg, data) => {
      slirp.deliverUdp(dg, data);
    },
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
        if (wanDebugEnabled()) dbg("wan tun rx", wanRxSummary(value));
        slirp.handleFrame(wrapIp(cfg.routerMac, value));
      }
    } catch {
      // reader cancelled on disable, or the tap errored — either way, stop.
    }
  };
  void pump();

  const reapMs = Math.max(1000, Math.floor(idleMs / 2));
  const reapTimer = setIntervalFn(() => {
    conntrack.reap();
    const cutoff = now() - idleMs;
    for (const [stream, flow] of halfClosed) {
      if (flow.lastActivity > cutoff) continue;
      halfClosed.delete(stream);
      stream.close();
      flow.conn.close();
    }
  }, reapMs);

  return {
    disable() {
      if (!up) return;
      up = false;
      clearIntervalFn(reapTimer);
      reader.cancel().catch(() => {});
      conntrack.clear();
      halfClosed.clear();
      client.destroy();
      writer.releaseLock();
    },
    status() {
      return {
        up,
        endpoint: cfg.url,
        connected: client.connected,
        label: cfg.label ?? cfg.url,
        phase: client.phase,
        dialFailed: client.dialFailed,
        tcpFlows: slirp.tcpConn.size,
        udpFlows: conntrack.size,
      };
    },
  };
}
