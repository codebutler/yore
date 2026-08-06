// Keyed-LAN divert (plan L7): claim, own-prefix close, fail-closed
// resolution, verify-before-splice, and a full guest↔peer byte splice.
import { describe, expect, test } from "bun:test";
import { Slirp, type WanCtx, type TCPConnection } from "../wan/slirp.ts";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  parseIpv6Text,
  ETHERTYPE_IPV6,
  IPV6_NEXT_TCP,
  type PacketSpec,
} from "../wan/codecs.ts";
import { toLanPrefix, IDENTITY_YORE } from "../yore6-addr.ts";
import { tryHandleKeyedLanTcp, type LanDivertDeps } from "./lan-divert.ts";

const MY_KEY = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const PEER_KEY = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const WRONG_KEY = "ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100";

const GW_MAC = new Uint8Array([0x52, 0x54, 0x00, 0xcb, 0x00, 0x03]);
const buf = createEthEncoderBuf(1500);

const peerPrefix = toLanPrefix(IDENTITY_YORE, PEER_KEY).bytes;
const PEER_GUEST = new Uint8Array(peerPrefix);
PEER_GUEST[15] = 0x42;
const myPrefix = toLanPrefix(IDENTITY_YORE, MY_KEY).bytes;
const MY_GUEST_SRC = new Uint8Array(myPrefix);
MY_GUEST_SRC[15] = 0x10;

function makeSlirpConn(dest: Uint8Array): {
  conn: TCPConnection;
  frames: Uint8Array[];
  slirp: Slirp;
  guestSend: (tcp: PacketSpec["tcp"], data?: Uint8Array) => void;
} {
  const frames: Uint8Array[] = [];
  let captured: TCPConnection | null = null;
  const ctx: WanCtx = {
    routerMac: GW_MAC,
    routerIp: new Uint8Array([10, 0, 2, 2]),
    routerIp6: parseIpv6Text("fdcb:0:0:2::2"),
    receive: (f) => frames.push(new Uint8Array(f)),
    onTcpConnect: (c) => {
      captured = c;
    },
    onUdpDatagram: () => {},
  };
  const slirp = new Slirp(ctx);
  const guestSend = (tcp: PacketSpec["tcp"], data?: Uint8Array) => {
    const spec: PacketSpec = {
      eth: { ethertype: ETHERTYPE_IPV6, src: GW_MAC, dest: GW_MAC },
      ipv6: { nextHeader: IPV6_NEXT_TCP, src: MY_GUEST_SRC, dest },
      tcp,
    };
    if (data) spec.tcp_data = data;
    slirp.handleFrame(new Uint8Array(makePacket(buf, spec)));
  };
  // Guest SYN → onTcpConnect captures the connection.
  guestSend({ sport: 40000, dport: 80, seq: 100, ackn: 0, winsize: 64240, syn: true });
  if (!captured) throw new Error("no SYN dispatched");
  return { conn: captured, frames, slirp, guestSend };
}

function makeDeps(overrides: Partial<LanDivertDeps> = {}): LanDivertDeps {
  return {
    ownPubkey: () => MY_KEY,
    cachedKeyFor: () => null,
    resolveByRoster: () => ({ pubkey: PEER_KEY }),
    openStream: async () => {
      const { readable } = new TransformStream<Uint8Array, Uint8Array>();
      return { readable, writable: new WritableStream<Uint8Array>() };
    },
    ...overrides,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 10));

/** True when the slirp emitted a FIN or RST back to the guest. */
function sawClose(frames: Uint8Array[]): boolean {
  return frames.some((f) => {
    const p = parseEthernet(f);
    return !!p.tcp && (p.tcp.fin || p.tcp.rst);
  });
}

describe("keyed-LAN divert", () => {
  test("non-keyed dest is not claimed", () => {
    const { conn } = makeSlirpConn(parseIpv6Text("2001:db8::1"));
    expect(tryHandleKeyedLanTcp(conn, parseIpv6Text("2001:db8::1"), 80, makeDeps())).toBe(false);
  });

  test("own-prefix dest on the TUN is claimed and closed", async () => {
    const dest = new Uint8Array(myPrefix);
    dest[15] = 0x99;
    const { conn, frames } = makeSlirpConn(dest);
    expect(tryHandleKeyedLanTcp(conn, dest, 80, makeDeps())).toBe(true);
    await flush();
    expect(sawClose(frames)).toBe(true);
  });

  test("ambiguous roster resolution fails closed and kicks the transport", async () => {
    const { conn, frames } = makeSlirpConn(PEER_GUEST);
    let kicked = false;
    const deps = makeDeps({
      resolveByRoster: () => ({ ambiguous: true }),
      ensureTransport: () => {
        kicked = true;
      },
    });
    expect(tryHandleKeyedLanTcp(conn, PEER_GUEST, 80, deps)).toBe(true);
    await flush();
    expect(kicked).toBe(true);
    expect(sawClose(frames)).toBe(true);
  });

  test("no peer for prefix closes", async () => {
    const { conn, frames } = makeSlirpConn(PEER_GUEST);
    expect(
      tryHandleKeyedLanTcp(conn, PEER_GUEST, 80, makeDeps({ resolveByRoster: () => null })),
    ).toBe(true);
    await flush();
    expect(sawClose(frames)).toBe(true);
  });

  test("cached key that fails prefix verification closes (never splices)", async () => {
    const { conn, frames } = makeSlirpConn(PEER_GUEST);
    let opened = false;
    const deps = makeDeps({
      cachedKeyFor: () => WRONG_KEY,
      openStream: async () => {
        opened = true;
        throw new Error("must not open");
      },
    });
    expect(tryHandleKeyedLanTcp(conn, PEER_GUEST, 80, deps)).toBe(true);
    await flush();
    expect(opened).toBe(false);
    expect(sawClose(frames)).toBe(true);
  });

  test("resolved peer splices bytes both ways with the guest src carried in the open", async () => {
    const { conn, frames, guestSend } = makeSlirpConn(PEER_GUEST);
    const toPeer: Uint8Array[] = [];
    let openReq: { destAddr: string; destPort: number; srcAddr?: string; srcPort?: number } | null =
      null;
    // Peer side: echo a greeting, capture what the guest sends.
    let peerPush!: (b: Uint8Array) => void;
    const peerReadable = new ReadableStream<Uint8Array>({
      start(c) {
        peerPush = (b) => c.enqueue(b);
      },
    });
    const deps = makeDeps({
      cachedKeyFor: () => PEER_KEY,
      openStream: async (pubkey, req) => {
        expect(pubkey).toBe(PEER_KEY);
        openReq = req;
        return {
          readable: peerReadable,
          writable: new WritableStream<Uint8Array>({
            write(b) {
              toPeer.push(b);
            },
          }),
        };
      },
    });
    expect(tryHandleKeyedLanTcp(conn, PEER_GUEST, 80, deps)).toBe(true);
    await flush();
    expect(openReq).toBeTruthy();
    expect(openReq!.destPort).toBe(80);
    expect(openReq!.srcPort).toBe(40000);
    expect(openReq!.srcAddr).toContain(":"); // the guest's v6 source

    // guest → peer (ack the SYN/ACK implicitly via data segment)
    guestSend(
      { sport: 40000, dport: 80, seq: 101, ackn: 1338, winsize: 64240, ack: true },
      new Uint8Array([7, 7]),
    );
    await flush();
    expect(toPeer.some((b) => b.length === 2 && b[0] === 7)).toBe(true);

    // peer → guest
    peerPush(new Uint8Array([1, 2, 3]));
    await flush();
    const dataFrame = frames.map((f) => parseEthernet(f)).find((p) => p.tcp_data?.length === 3);
    expect(dataFrame).toBeTruthy();
  });
});
