// Integration: drive the REAL vendored tcpip.js stack to prove the pc#714
// gateway-termination wiring end to end. The wan0 uplink is an L3 TUN (a /0
// catch-all default route) created BEFORE the bridge; a guest's off-LAN frame,
// sent to the gateway MAC, is FORWARDED by lwIP out the TUN, terminated by the
// slirp, and re-originated over (a faked) Wisp — and the reply, written back to
// the TUN, is routed through the bridge to the guest. Both directions run on
// the real stack; only the Wisp hop is faked (no relay in the sandbox — real
// end-to-end egress is a deploy check). Same node-loader dodge as tap-pool.test.
//
// This is the regression proof for the bug #710 root-caused: the bridge does
// NOT switch unicast tap→tap, so a slirp on a bridged tap could never receive
// guest frames. Terminating at the gateway (which DOES receive them) is the fix.

import { test, expect, beforeAll } from "bun:test";
import { dhcpServeOptions, DEFAULT_CONFIG } from "../config.ts";
import { enableWan, type WispClientLike, type WanDeps } from "./wan.ts";
import { macBytes, ipBytes, WAN_ROUTER_MAC, WAN_ROUTER_IP } from "./config.ts";
import type { WispStream, WispStreamType } from "./wisp-client.ts";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ETHERTYPE_IPV4,
  ETHERTYPE_ARP,
  IPV4_PROTO_TCP,
  type ParsedPacket,
} from "./codecs.ts";

const GW_MAC = "52:54:00:cb:00:01"; // the lwIP bridge/gateway MAC
const GUEST_MAC = "52:54:00:cb:02:01";
const GUEST_IP = "10.0.2.100";
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const ip = (s: string) => Uint8Array.from(s.split(".").map((b) => parseInt(b, 10)));
const d4 = (a: Uint8Array) => `${a[0]}.${a[1]}.${a[2]}.${a[3]}`;

type Tap = { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
interface TcpConn {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
}
interface TestStack {
  interfaces: {
    createTap(o: { mac: string }): Promise<Tap>;
    createTun(o: { ip: string }): Promise<Tap>;
    createBridge(o: { ports: Tap[]; mac: string; ip: string }): Promise<unknown>;
  };
  tcp: { connect(o: { host: string; port: number }): Promise<TcpConn> };
  udp: unknown;
}
let tcpip: {
  createStack: () => Promise<TestStack>;
  createDhcp: (t: unknown) => Promise<{ serve: (o: unknown) => Promise<unknown> }>;
};

beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  // @ts-expect-error — deleting an optional property for the loader dodge
  delete process.versions.node;
  try {
    tcpip = await import("../../../vendor/tcpip/tcpip.mjs");
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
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
  opened: { type: WispStreamType; host: string; port: number; stream: FakeStream }[] = [];
  open(type: WispStreamType, host: string, port: number): WispStream {
    const stream = new FakeStream();
    this.opened.push({ type, host, port, stream });
    return stream;
  }
  destroy(): void {}
}

const noTimers: WanDeps = {
  setInterval: () => 0 as unknown as ReturnType<typeof setInterval>,
  clearInterval: () => {},
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = createEthEncoderBuf();

/** A passive guest NIC on the bridge: answers ARP who-has for its own IP (so
 *  lwIP can deliver forwarded replies) and collects the IP frames it receives. */
function guestNic(tap: Tap) {
  const w = tap.writable.getWriter();
  const got: ParsedPacket[] = [];
  (async () => {
    const r = tap.readable.getReader();
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      if (!value) continue;
      const p = parseEthernet(value);
      if (p.arp && p.arp.oper === 1 && d4(p.arp.tpa) === GUEST_IP) {
        await w.write(
          makePacket(enc, {
            eth: { ethertype: ETHERTYPE_ARP, src: hexMac(GUEST_MAC), dest: p.eth!.src },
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
  // TUN BEFORE the bridge (order is load-bearing — see index.ts): the /0 TUN is
  // the catch-all default route, the bridge wins on-LAN return traffic.
  const wanTun = await stack.interfaces.createTun({ ip: `${WAN_ROUTER_IP}/0` });
  const bridge = await stack.interfaces.createBridge({
    ports: [guestTap],
    mac: GW_MAC,
    ip: "10.0.2.1/24",
  });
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
  const synack = guest.got.filter((p) => p.tcp?.syn && p.tcp?.ack && d4(p.ipv4!.dest) === GUEST_IP);
  expect(synack.length).toBeGreaterThan(0);

  // Direction B — internet → guest: server bytes arrive on the Wisp stream and
  // are routed back to the guest as a TCP segment.
  const body = new TextEncoder().encode("HTTP/1.1 200 OK");
  fc.opened[0].stream.onData!(body);
  await sleep(200);
  const seg = guest.got.filter(
    (p) => p.tcp && d4(p.ipv4!.dest) === GUEST_IP && (p.tcp_data?.length ?? 0) > 0,
  );
  expect(seg.length).toBeGreaterThan(0);
  expect([...(seg.at(-1)!.tcp_data ?? [])]).toEqual([...body]);

  wan.disable();
});

// The unification proof: a HOST-originated connection (Wine/Executor/curl, via
// vnet.hostConnect → stack.tcp.connect) to an off-LAN IP takes the SAME route a
// guest frame does — lwIP forwards it out the /0 wan0 TUN, the slirp terminator
// dials Wisp — with no separate host-socket Wisp path (openTcp is gone, pc#714).
test("a host-originated stack.tcp.connect to an off-LAN IP egresses the wan0 TUN over Wisp", async () => {
  const stack = await tcpip.createStack();
  const wanTun = await stack.interfaces.createTun({ ip: `${WAN_ROUTER_IP}/0` });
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
