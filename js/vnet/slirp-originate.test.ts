// Host-originated IPv6 TCP through the TUN slirp (plan L8 inbound serving).
import { describe, expect, test } from "bun:test";
import { Slirp, type WanCtx } from "./wan/slirp.ts";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  parseIpv6Text,
  ETHERTYPE_IPV6,
  IPV6_NEXT_TCP,
  type PacketSpec,
} from "./wan/codecs.ts";
import { makeSlirpOriginator, setOriginator, getOriginator } from "./slirp-originate.ts";

const GW_MAC = new Uint8Array([0x52, 0x54, 0x00, 0xcb, 0x00, 0x03]);
const GUEST = parseIpv6Text("fdcb:a1a1:b2c3:d4e5::100");
const SRC = parseIpv6Text("fdcb:a1ff:eeee:dddd::1"); // requester's keyed prefix (off-LAN here)
const buf = createEthEncoderBuf(1500);

function makeCtx(frames: Uint8Array[]): WanCtx {
  return {
    routerMac: GW_MAC,
    routerIp: new Uint8Array([10, 0, 2, 2]),
    routerIp6: parseIpv6Text("fdcb:a1a1:b2c3:d4e5::2"),
    lan6: { network: parseIpv6Text("fdcb:a1a1:b2c3:d4e5::"), prefixLen: 64 },
    receive: (f) => frames.push(new Uint8Array(f)),
    onTcpConnect: () => {},
    onUdpDatagram: () => {},
  };
}

/** Wrap a guest-side reply packet and feed it to the slirp (as the TUN pump would). */
function guestPacket(slirp: Slirp, tcp: PacketSpec["tcp"], data?: Uint8Array) {
  const spec: PacketSpec = {
    eth: { ethertype: ETHERTYPE_IPV6, src: GW_MAC, dest: GW_MAC },
    ipv6: { nextHeader: IPV6_NEXT_TCP, src: GUEST, dest: SRC },
    tcp,
  };
  if (data) spec.tcp_data = data;
  slirp.handleFrame(new Uint8Array(makePacket(buf, spec)));
}

describe("slirp originate (v6)", () => {
  test("connect6 sends a SYN with the right addressing and completes on SYN/ACK", async () => {
    const frames: Uint8Array[] = [];
    const slirp = new Slirp(makeCtx(frames));
    const orig = makeSlirpOriginator(slirp);

    const p = orig.connect6({ srcIp: SRC, srcPort: 50000, dstIp: GUEST, dstPort: 80 });
    // Let the promise executor run + SYN emit (synchronous, but be safe).
    expect(frames.length).toBe(1);
    const syn = parseEthernet(frames[0]);
    expect(syn.ipv6).toBeTruthy();
    expect(syn.tcp!.syn).toBe(true);
    expect(syn.tcp!.sport).toBe(50000);
    expect(syn.tcp!.dport).toBe(80);

    // Guest answers SYN/ACK.
    guestPacket(slirp, {
      sport: 80,
      dport: 50000,
      seq: 5000,
      ackn: 1338,
      winsize: 64240,
      syn: true,
      ack: true,
    });
    const duplex = await p;

    // Host → guest data flows out as a PSH segment.
    const w = duplex.writable.getWriter();
    await w.write(new Uint8Array([1, 2, 3]));
    const out = frames.map((f) => parseEthernet(f)).find((pk) => pk.tcp_data?.length === 3);
    expect(out).toBeTruthy();

    // Guest → host data is delivered on the readable.
    const r = duplex.readable.getReader();
    guestPacket(
      slirp,
      { sport: 80, dport: 50000, seq: 5001, ackn: 1338 + 3, winsize: 64240, ack: true },
      new Uint8Array([9, 8]),
    );
    const { value } = await r.read();
    expect([...(value ?? [])]).toEqual([9, 8]);
  });

  test("RST during handshake rejects", async () => {
    const frames: Uint8Array[] = [];
    const slirp = new Slirp(makeCtx(frames));
    const orig = makeSlirpOriginator(slirp);
    const p = orig.connect6({ srcIp: SRC, srcPort: 50001, dstIp: GUEST, dstPort: 81 });
    guestPacket(slirp, { sport: 81, dport: 50001, seq: 1, ackn: 1338, winsize: 0, rst: true });
    await expect(p).rejects.toThrow(/refused/);
    expect(slirp.tcpConn.size).toBe(0);
  });

  test("handshake timeout rejects and releases the tuple", async () => {
    const slirp = new Slirp(makeCtx([]));
    const orig = makeSlirpOriginator(slirp);
    const p = orig.connect6({
      srcIp: SRC,
      srcPort: 50002,
      dstIp: GUEST,
      dstPort: 82,
      timeoutMs: 10,
    });
    await expect(p).rejects.toThrow(/timed out/);
    expect(slirp.tcpConn.size).toBe(0);
  });

  test("registry set/get", () => {
    const o = makeSlirpOriginator(new Slirp(makeCtx([])));
    setOriginator(o);
    expect(getOriginator()).toBe(o);
    setOriginator(null);
    expect(getOriginator()).toBeNull();
  });
});
