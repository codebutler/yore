import { loadTcpipTestModule, type TcpipTestModule } from "../tcpip-test.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
// Integration: drive the REAL vendored tcpip.js stack to prove the pc#714
// gateway-termination wiring end to end. The wan0 uplink is an L3 TUN (a /0
// catch-all default route) created BEFORE the bridge; a guest's off-LAN frame,
// sent to the gateway MAC, is FORWARDED by lwIP out the TUN, terminated by the
// slirp, and re-originated over (a faked) Wisp — and the reply, written back to
// the TUN, is routed through the bridge to the guest. Both directions run on
// the real stack; only the Wisp hop is faked (no relay in the sandbox — real
// end-to-end egress is a deploy check).
//
// This is the regression proof for the bug #710 root-caused: a slirp on a
// bridged tap answered as that tap's own hardware address, and lwIP's bridge
// delivers a unicast for any port's own address to the CPU, never the port
// (bridgeif_is_local_mac; see ../bridge-unicast.test.ts), so the slirp never
// received guest frames. Terminating at the gateway (which DOES receive them)
// is the fix.

import { test, expect, beforeAll } from "bun:test";
import { dhcpServeOptions, DEFAULT_CONFIG } from "../config.ts";
import { enableWan, type WispClientLike, type WanDeps } from "./wan.ts";
import {
  macBytes,
  ipBytes,
  ip6Bytes,
  WAN_ROUTER_MAC,
  WAN_ROUTER_IP,
  WAN_ROUTER_IP6,
} from "../../wan/config.ts";
import type { WispStream, WispStreamType } from "./wisp-client.ts";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  formatIp,
  ETHERTYPE_IPV4,
  ETHERTYPE_IPV6,
  ETHERTYPE_ARP,
  IPV4_PROTO_TCP,
  IPV6_NEXT_TCP,
  IPV6_NEXT_ICMPV6,
  ICMPV6_NEIGHBOR_SOLICIT,
  ICMPV6_NEIGHBOR_ADVERT,
  type ParsedPacket,
} from "./codecs.ts";

const GW_MAC = "52:54:00:cb:00:01"; // the lwIP bridge/gateway MAC
const GUEST_MAC = "52:54:00:cb:02:01";
const GUEST_IP = "10.0.2.100";
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const ip = (s: string) => Uint8Array.from(s.split(".").map((b) => parseInt(b, 10)));
const d4 = (a: Uint8Array) => `${String(a[0])}.${String(a[1])}.${String(a[2])}.${String(a[3])}`;

type Tap = { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
let tcpip: TcpipTestModule;

beforeAll(async () => {
  tcpip = await loadTcpipTestModule();
});

class FakeStream implements WispStream {
  readonly streamId = 1;
  onData: ((d: Uint8Array) => void) | null = null;
  onClose: ((r: number) => void) | null = null;
  sent: Uint8Array[] = [];
  send(d: Uint8Array): void {
    this.sent.push(new Uint8Array(d));
  }
  close(): void {}
}
class FakeClient implements WispClientLike {
  connected = true;
  phase = "ready" as const;
  dialFailed = false;
  opened: { type: WispStreamType; host: string; port: number; stream: FakeStream }[] = [];
  open(type: WispStreamType, host: string, port: number): WispStream {
    const stream = new FakeStream();
    this.opened.push({ type, host, port, stream });
    return stream;
  }
  destroy(): void {}
}

const noTimers: WanDeps = {
  setInterval: () => 0,
  clearInterval: () => {},
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = createEthEncoderBuf();

/** A passive guest NIC on the bridge: answers ARP who-has for its own IP (so
 *  lwIP can deliver forwarded replies) and collects the IP frames it receives. */
function guestNic(tap: Tap) {
  const w = tap.writable.getWriter();
  const got: ParsedPacket[] = [];
  void (async () => {
    const r = tap.readable.getReader();
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      const p = parseEthernet(value);
      if (p.arp && p.arp.oper === 1 && d4(p.arp.tpa) === GUEST_IP) {
        await w.write(
          makePacket(enc, {
            eth: {
              ethertype: ETHERTYPE_ARP,
              src: hexMac(GUEST_MAC),
              dest: requireFixture(p.eth, "integration.test.ts:117: expected p.eth").src,
            },
            arp: {
              htype: 1,
              ptype: ETHERTYPE_IPV4,
              oper: 2,
              sha: hexMac(GUEST_MAC),
              spa: ip(GUEST_IP),
              tha: p.arp.sha,
              tpa: p.arp.spa,
            },
          }),
        );
      } else if (p.ipv4) {
        got.push(p);
      }
    }
  })();
  return { w, got };
}

test("guest off-LAN frame is forwarded to the wan0 TUN and the reply routes back (pc#714)", async () => {
  const stack = await tcpip.createStack();
  const guestTap = await stack.interfaces.createTap({ mac: GUEST_MAC });
  const wanTun = await stack.interfaces.createTun({});
  await wanTun.addAddress(`${WAN_ROUTER_IP}/32`);
  stack.routes.add({ destination: "0.0.0.0/0", via: wanTun });
  const bridge = await stack.interfaces.createBridge({
    ports: [guestTap],
    mac: GW_MAC,
    ip: "10.0.2.1/24",
  });
  if (!bridge) throw new Error("Expected the LAN bridge fixture");
  expect(bridge).toBeTruthy();

  // DHCP advertises the gateway itself as the default route (no separate wan IP).
  const dhcp = await tcpip.createDhcp(stack.udp);
  const server = await dhcp.serve(dhcpServeOptions(DEFAULT_CONFIG));
  expect(server).toBeTruthy();

  const fc = new FakeClient();
  const wan = enableWan(
    wanTun,
    {
      url: "wss://demo.example/",
      routerMac: macBytes(WAN_ROUTER_MAC),
      routerIp: ipBytes(WAN_ROUTER_IP),
      lan: { network: ip("10.0.2.0"), mask: ip("255.255.255.0") },
    },
    { createClient: () => fc, ...noTimers },
  );
  expect(wan.status().up).toBe(true);

  const guest = guestNic(guestTap);
  await sleep(60);

  // Direction A — guest → internet: the guest sends an off-LAN SYN to the
  // gateway MAC; lwIP forwards it out the TUN; the slirp dials Wisp.
  await guest.w.write(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV4, src: hexMac(GUEST_MAC), dest: hexMac(GW_MAC) },
      ipv4: { proto: IPV4_PROTO_TCP, src: ip(GUEST_IP), dest: ip("1.1.1.1") },
      tcp: { sport: 51000, dport: 443, seq: 1000, ackn: 0, winsize: 64240, syn: true },
    }),
  );
  await sleep(200);

  // The terminator dialed the real destination over Wisp…
  expect(fc.opened.length).toBe(1);
  expect(fc.opened[0]).toMatchObject({ type: "tcp", host: "1.1.1.1", port: 443 });
  // …and its SYN/ACK was routed back through the bridge to the guest.
  const synack = guest.got.filter(
    (p) =>
      p.tcp?.syn &&
      p.tcp.ack &&
      d4(requireFixture(p.ipv4, "integration.test.ts:186: expected p.ipv4").dest) === GUEST_IP,
  );
  expect(synack.length).toBeGreaterThan(0);

  // Direction B — internet → guest: server bytes arrive on the Wisp stream and
  // are routed back to the guest as a TCP segment.
  const body = new TextEncoder().encode("HTTP/1.1 200 OK");
  const responseStream = fc.opened[0].stream;
  requireFixture(responseStream.onData, "Wisp stream data handler").call(responseStream, body);
  await sleep(200);
  const seg = guest.got.filter(
    (p) =>
      p.tcp &&
      d4(requireFixture(p.ipv4, "integration.test.ts:195: expected p.ipv4").dest) === GUEST_IP &&
      (p.tcp_data?.length ?? 0) > 0,
  );
  expect(seg.length).toBeGreaterThan(0);
  expect([
    ...(requireFixture(seg.at(-1), "integration.test.ts:198: expected seg.at(-1)").tcp_data ?? []),
  ]).toEqual([...body]);

  wan.disable();
});

// The unification proof: a HOST-originated connection (Wine/Executor/curl, via
// vnet.hostConnect → stack.tcp.connect) to an off-LAN IP takes the SAME route a
// guest frame does — lwIP forwards it out the /0 wan0 TUN, the slirp terminator
// dials Wisp — with no separate host-socket Wisp path (openTcp is gone, pc#714).
test("a host-originated stack.tcp.connect to an off-LAN IP egresses the wan0 TUN over Wisp", async () => {
  const stack = await tcpip.createStack();
  const wanTun = await stack.interfaces.createTun({});
  await wanTun.addAddress(`${WAN_ROUTER_IP}/32`);
  stack.routes.add({ destination: "0.0.0.0/0", via: wanTun });
  await stack.interfaces.createBridge({ ports: [], mac: GW_MAC, ip: "10.0.2.1/24" });

  const fc = new FakeClient();
  const wan = enableWan(
    wanTun,
    {
      url: "wss://demo.example/",
      routerMac: macBytes(WAN_ROUTER_MAC),
      routerIp: ipBytes(WAN_ROUTER_IP),
      lan: { network: ip("10.0.2.0"), mask: ip("255.255.255.0") },
    },
    { createClient: () => fc, ...noTimers },
  );
  expect(wan.status().up).toBe(true);

  // hostConnect's core move: originate straight into the stack, no Wisp client
  // of its own. lwIP has no on-LAN match for 1.1.1.1, so it forwards out wan0.
  const conn = await stack.tcp.connect({ host: "1.1.1.1", port: 443 });
  await sleep(200);

  // The terminator re-originated it as a Wisp TCP stream to the real dest.
  expect(fc.opened.length).toBe(1);
  expect(fc.opened[0]).toMatchObject({ type: "tcp", host: "1.1.1.1", port: 443 });

  // And bytes flow host → TUN → slirp → Wisp.
  const w = conn.writable.getWriter();
  await w.write(new TextEncoder().encode("GET / HTTP/1.0\r\n\r\n"));
  await sleep(120);
  expect(fc.opened[0].stream.sent.length).toBeGreaterThan(0);

  wan.disable();
});

// Dual-stack companion to the IPv4 pc#714 proof: a guest IPv6 SYN to an
// off-LAN destination is forwarded out wan0, terminated by the slirp, and
// re-originated as a Wisp CONNECT with a compressed IPv6 hostname.
test("guest IPv6 off-LAN SYN egresses wan0 over Wisp with a compressed IPv6 host", async () => {
  const stack = await tcpip.createStack();
  const guestTap = await stack.interfaces.createTap({ mac: GUEST_MAC });
  const wanTun = await stack.interfaces.createTun({});
  await wanTun.addAddress(`${WAN_ROUTER_IP}/32`);
  await wanTun.addAddress(`${WAN_ROUTER_IP6}/128`);
  stack.routes.add({ destination: "0.0.0.0/0", via: wanTun });
  stack.routes.add({ destination: "::/0", via: wanTun });
  const bridge = await stack.interfaces.createBridge({
    ports: [guestTap],
    mac: GW_MAC,
    ip: "10.0.2.1/24",
  });
  if (!bridge) throw new Error("Expected the LAN bridge fixture");
  await bridge.addAddress("fdcb:0:0:2::1/64");

  const fc = new FakeClient();
  const wan = enableWan(
    wanTun,
    {
      url: "wss://demo.example/",
      routerMac: macBytes(WAN_ROUTER_MAC),
      routerIp: ipBytes(WAN_ROUTER_IP),
      routerIp6: ip6Bytes(WAN_ROUTER_IP6),
      lan: { network: ip("10.0.2.0"), mask: ip("255.255.255.0") },
      lan6: { network: ip6Bytes("fdcb:0:0:2::"), prefixLen: 64 },
    },
    { createClient: () => fc, ...noTimers },
  );

  const guestIp6 = ip6Bytes("fdcb:0:0:2::100");
  const destIp6 = ip6Bytes("2001:db8::53");
  const gwIp6 = ip6Bytes("fdcb:0:0:2::1");
  const guest = guestNic6(guestTap, guestIp6);
  await sleep(80);

  // Neighbor Solicitation for the gateway ULA (with SLLAO so the bridge
  // learns our MAC for the return path).
  const nsBody = new Uint8Array(32);
  nsBody.set(gwIp6, 4);
  nsBody[24] = 1; // Source Link-Layer Address
  nsBody[25] = 1;
  nsBody.set(hexMac(GUEST_MAC), 26);
  await guest.w.write(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV6, src: hexMac(GUEST_MAC), dest: hexMac(GW_MAC) },
      ipv6: {
        nextHeader: IPV6_NEXT_ICMPV6,
        src: guestIp6,
        dest: gwIp6,
        hopLimit: 255,
      },
      icmp: { type: ICMPV6_NEIGHBOR_SOLICIT, code: 0, data: nsBody },
    }),
  );
  await sleep(60);

  await guest.w.write(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV6, src: hexMac(GUEST_MAC), dest: hexMac(GW_MAC) },
      ipv6: { nextHeader: IPV6_NEXT_TCP, src: guestIp6, dest: destIp6, hopLimit: 64 },
      tcp: { sport: 51000, dport: 443, seq: 1000, ackn: 0, winsize: 64240, syn: true },
    }),
  );
  await sleep(200);

  expect(fc.opened.length).toBe(1);
  expect(fc.opened[0]).toMatchObject({ type: "tcp", host: "2001:db8::53", port: 443 });
  const synack = guest.got.filter(
    (p) => p.tcp?.syn && p.tcp.ack && p.ipv6 && formatIp(p.ipv6.dest) === "fdcb:0:0:2::100",
  );
  expect(synack.length).toBeGreaterThan(0);

  wan.disable();
});

/** IPv6 guest NIC: answers NDP NS for its own address; collects IPv6 frames. */
function guestNic6(tap: Tap, guestIp6: Uint8Array) {
  const w = tap.writable.getWriter();
  const got: ParsedPacket[] = [];
  void (async () => {
    const r = tap.readable.getReader();
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      const p = parseEthernet(value);
      if (p.icmp && p.icmp.type === ICMPV6_NEIGHBOR_SOLICIT && p.ipv6 && p.icmp.data.length >= 20) {
        const target = p.icmp.data.subarray(4, 20);
        let match = true;
        for (let i = 0; i < 16; i++) if (target[i] !== guestIp6[i]) match = false;
        if (match) {
          const withOpt = new Uint8Array(32);
          withOpt[0] = 0x60; // S+O
          withOpt.set(guestIp6, 4);
          withOpt[24] = 2;
          withOpt[25] = 1;
          withOpt.set(hexMac(GUEST_MAC), 26);
          await w.write(
            makePacket(enc, {
              eth: {
                ethertype: ETHERTYPE_IPV6,
                src: hexMac(GUEST_MAC),
                dest: requireFixture(p.eth, "integration.test.ts:347: expected p.eth").src,
              },
              ipv6: {
                nextHeader: IPV6_NEXT_ICMPV6,
                src: guestIp6,
                dest: p.ipv6.src,
                hopLimit: 255,
              },
              icmp: { type: ICMPV6_NEIGHBOR_ADVERT, code: 0, data: withOpt },
            }),
          );
        }
      } else if (p.ipv6) {
        got.push(p);
      }
    }
  })();
  return { w, got };
}
