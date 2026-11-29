// uplink.ts — Wine's way out of its virtual LAN room, in the worker.
//
// The vendored engine owns Winsock end to end: sockets, the byte rings,
// WSAAsyncSelect notification, blocking and non-blocking semantics, and the
// resolver/format half of ws2_32 all live in its WAT. What it does NOT do is
// reach anything outside its own room: a connection becomes a stream of vln/1
// frames on a "wire" (`ctx.vlanWire`: send / peek / commit), and an address
// leaves the room only when the embedder's optional uplink (`ctx.netUplink`:
// routes / resolve) claims it.
//
// This module is that embedder half for pc. It claims every address outside
// the room, hands out a synthetic address per resolved name (the real lookup
// happens on the shell's side, where the connection is opened by name), and
// terminates the frames the guest sends: SYN opens a stream through the shell
// (`uplink-open` → Yore's vnet / Wisp seam), DATA and FIN follow it, and the
// shell's stream events come back as SYNACK / DATA / FIN / RST frames queued
// for the engine's next pump. Only TCP is carried: the engine puts datagram
// sockets on the same wire with no frame type of their own, so UDP does not
// leave the room yet.
//
// Pure and DOM-free (bun-tested): the transport is two callbacks.

/** vln/1 framing, as documented in the engine's src/09d-winsock.wat:
 *  a 28-byte little-endian header (magic, type, src ip, src port, dst ip,
 *  dst port, payload length), then at most 4096 payload bytes. */
export const VLN_MAGIC = 0x314e4c56; // "VLN1"
export const VLN_HDR = 28;
export const VLN_MAX_PAYLOAD = 4096;
export const VLN = { SYN: 1, SYNACK: 2, DATA: 3, FIN: 4, RST: 5 } as const;

export interface VlnFrame {
  type: number;
  sip: number;
  sport: number;
  dip: number;
  dport: number;
  payload: Uint8Array;
}

export function encodeFrame(f: VlnFrame): Uint8Array {
  const out = new Uint8Array(VLN_HDR + f.payload.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, VLN_MAGIC, true);
  v.setUint32(4, f.type, true);
  v.setUint32(8, f.sip >>> 0, true);
  v.setUint32(12, f.sport >>> 0, true);
  v.setUint32(16, f.dip >>> 0, true);
  v.setUint32(20, f.dport >>> 0, true);
  v.setUint32(24, f.payload.length, true);
  out.set(f.payload, VLN_HDR);
  return out;
}

/** Parse one frame; null for anything that is not a well-formed vln/1 frame
 *  (the engine shares the wire with other protocols, e.g. its DDE frames). */
export function decodeFrame(bytes: Uint8Array): VlnFrame | null {
  if (bytes.length < VLN_HDR) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0, true) !== VLN_MAGIC) return null;
  const len = v.getUint32(24, true);
  if (len > VLN_MAX_PAYLOAD || VLN_HDR + len > bytes.length) return null;
  return {
    type: v.getUint32(4, true),
    sip: v.getUint32(8, true),
    sport: v.getUint32(12, true),
    dip: v.getUint32(16, true),
    dport: v.getUint32(20, true),
    payload: bytes.slice(VLN_HDR, VLN_HDR + len),
  };
}

/** Host-order IPv4 → dotted quad. */
export function dotted(ip: number): string {
  return [ip >>> 24, (ip >>> 16) & 0xff, (ip >>> 8) & 0xff, ip & 0xff].join(".");
}

/** The room pc's Wine joins, and this process's address in it. */
export const ROOM_LOCAL_IP = "10.0.2.15";

// Names resolve into 198.18.0.0/15 (RFC 2544 benchmarking space): never a real
// destination, so a synthetic address can always be mapped back to its name.
const SYNTHETIC_BASE = 0xc6120001; // 198.18.0.1
const SYNTHETIC_MASK = 0xfffe0000;
const SYNTHETIC_NET = 0xc6120000;

/** What the uplink asks the shell to do (worker → main). */
export type UplinkRequest =
  | { type: "uplink-open"; id: number; host: string; port: number }
  | { type: "uplink-data"; id: number; bytes: Uint8Array }
  | { type: "uplink-close"; id: number };

/** What the shell reports about a stream (main → worker). */
export interface UplinkEvent {
  type: "uplink-event";
  id: number;
  kind: "open" | "data" | "end" | "error";
  bytes?: Uint8Array;
}

interface Stream {
  id: number;
  /** The guest's endpoint (frame src on the way out). */
  gip: number;
  gport: number;
  /** The far endpoint the guest addressed. */
  rip: number;
  rport: number;
}

export interface Uplink {
  /** ctx.vlanWire */
  wire: { send(bytes: Uint8Array): boolean; peek(): Uint8Array | null; commit(): void };
  /** ctx.netUplink */
  netUplink: { routes(ip: number): boolean; resolve(name: string): number };
  /** A shell stream event. */
  deliver(ev: UplinkEvent): void;
  /** Streams still open (teardown / tests). */
  openCount(): number;
}

export function createUplink(opts: {
  request: (req: UplinkRequest) => void;
  /** Called after frames are queued, so a parked guest pumps them now. */
  wake?: () => void;
}): Uplink {
  const inbound: Uint8Array[] = [];
  const byKey = new Map<string, Stream>();
  const byId = new Map<number, Stream>();
  const nameOf = new Map<number, string>();
  const addrOf = new Map<string, number>();
  let nextAddr = SYNTHETIC_BASE;
  let nextId = 1;

  const key = (ip: number, port: number, rip: number, rport: number): string =>
    `${String(ip >>> 0)}:${String(port)}>${String(rip >>> 0)}:${String(rport)}`;

  function queue(s: Stream, type: number, payload = new Uint8Array(0)): void {
    inbound.push(
      encodeFrame({ type, sip: s.rip, sport: s.rport, dip: s.gip, dport: s.gport, payload }),
    );
  }

  function drop(s: Stream): void {
    byId.delete(s.id);
    byKey.delete(key(s.gip, s.gport, s.rip, s.rport));
  }

  function hostFor(ip: number): string {
    return (ip & SYNTHETIC_MASK) >>> 0 === SYNTHETIC_NET
      ? (nameOf.get(ip >>> 0) ?? dotted(ip))
      : dotted(ip);
  }

  const wire = {
    send(bytes: Uint8Array): boolean {
      const f = decodeFrame(bytes);
      if (!f) return true; // not ours; a wire with no other listener drops it
      const k = key(f.sip, f.sport, f.dip, f.dport);
      const s = byKey.get(k);
      switch (f.type) {
        case VLN.SYN: {
          if (s) return true; // a retransmitted SYN for a stream already opening
          const ns: Stream = {
            id: nextId++,
            gip: f.sip,
            gport: f.sport,
            rip: f.dip,
            rport: f.dport,
          };
          byKey.set(k, ns);
          byId.set(ns.id, ns);
          opts.request({ type: "uplink-open", id: ns.id, host: hostFor(f.dip), port: f.dport });
          return true;
        }
        case VLN.DATA:
          if (s && f.payload.length)
            opts.request({ type: "uplink-data", id: s.id, bytes: f.payload });
          return true;
        case VLN.FIN:
          // The shell's streams have no half-close, so the guest's orderly
          // close ends the stream both ways: answer with our FIN so the
          // engine's socket sees end-of-stream rather than waiting forever.
          if (s) {
            opts.request({ type: "uplink-close", id: s.id });
            queue(s, VLN.FIN);
            drop(s);
            opts.wake?.();
          }
          return true;
        case VLN.RST:
          if (s) {
            opts.request({ type: "uplink-close", id: s.id });
            drop(s);
          }
          return true;
        default:
          return true;
      }
    },
    peek(): Uint8Array | null {
      return inbound[0] ?? null;
    },
    commit(): void {
      inbound.shift();
    },
  };

  const netUplink = {
    // The engine consults the uplink only for addresses outside its room;
    // every one of them leaves through the shell.
    routes: (_ip: number): boolean => true,
    resolve(name: string): number {
      const n = name.trim().toLowerCase();
      if (!n) return 0;
      let a = addrOf.get(n);
      if (a === undefined) {
        a = nextAddr >>> 0;
        nextAddr = (nextAddr + 1) >>> 0;
        if ((nextAddr & SYNTHETIC_MASK) >>> 0 !== SYNTHETIC_NET) nextAddr = SYNTHETIC_BASE;
        const stale = nameOf.get(a);
        if (stale !== undefined) addrOf.delete(stale);
        addrOf.set(n, a);
        nameOf.set(a, n);
      }
      return a;
    },
  };

  function deliver(ev: UplinkEvent): void {
    const s = byId.get(ev.id);
    if (!s) return; // the guest already closed it
    switch (ev.kind) {
      case "open":
        queue(s, VLN.SYNACK);
        break;
      case "data": {
        const b = ev.bytes ?? new Uint8Array(0);
        for (let off = 0; off < b.length; off += VLN_MAX_PAYLOAD) {
          queue(s, VLN.DATA, b.subarray(off, Math.min(b.length, off + VLN_MAX_PAYLOAD)).slice());
        }
        break;
      }
      case "end":
        queue(s, VLN.FIN);
        drop(s);
        break;
      case "error":
        // Before SYNACK this is a refused connect; after it, a reset.
        queue(s, VLN.RST);
        drop(s);
        break;
    }
    opts.wake?.();
  }

  return { wire, netUplink, deliver, openCount: () => byId.size };
}
