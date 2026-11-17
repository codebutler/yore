import { required } from "../../../../std/testing/required.ts";
import { loadTcpipTestModule, type TcpipTestModule, type NetworkStack } from "../tcpip-test.ts";
// udp-egress.test.ts — the pc#714 guest-UDP-forwarding fix, proven against the
// REAL downstream-fork tcpip.wasm. Before the fix, lwIP
// swallowed every off-LAN guest UDP datagram locally (LWIP_IP_ACCEPT_UDP_PORT was
// (1) — accept-all) instead of forwarding it out the wan0 TUN, so guest DNS to a
// foreign resolver / QUIC / any UDP app silently died. This drives a guest UDP
// datagram end to end: forwarded out the TUN, re-originated as a Wisp UDP stream,
// and the reply routed back to the guest. Same shape as integration.test.ts
// (the TCP round-trip proof).
import { test, expect, beforeAll } from "bun:test";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ETHERTYPE_IPV4,
  ETHERTYPE_ARP,
  IPV4_PROTO_UDP,
} from "./codecs.ts";
import { enableWan } from "./wan.ts";
import { macBytes, ipBytes, WAN_ROUTER_MAC, WAN_ROUTER_IP } from "../../wan/config.ts";

let tcpip: TcpipTestModule;
beforeAll(async () => {
  tcpip = await loadTcpipTestModule();
});

const enc = createEthEncoderBuf();
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const ip = (s: string) => Uint8Array.from(s.split(".").map((b) => parseInt(b, 10)));
const d4 = (a: Uint8Array) => `${String(a[0])}.${String(a[1])}.${String(a[2])}.${String(a[3])}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const GW_MAC = "52:54:00:cb:00:01";
const GUEST_MAC = "52:54:00:cb:02:01";
const GUEST_IP = "10.0.2.100";

class FakeStream {
  readonly streamId = 1;
  onData: ((data: Uint8Array) => void) | null = null;
  onClose: ((reason: number) => void) | null = null;
  sent: Uint8Array[] = [];
  send(d: Uint8Array) {
    this.sent.push(new Uint8Array(d));
  }
  close() {}
}
class FakeClient {
  connected = true;
  phase = "ready" as const;
  dialFailed = false;
  opened: { type: "tcp" | "udp"; host: string; port: number; stream: FakeStream }[] = [];
  open(type: "tcp" | "udp", host: string, port: number) {
    const s = new FakeStream();
    this.opened.push({ type, host, port, stream: s });
    return s;
  }
  destroy() {}
}
const noTimers = { setInterval: () => 0, clearInterval: () => {} };

/** A guest NIC that answers ARP for its own IP and collects the frames it gets. */
function guestNic(tap: Awaited<ReturnType<NetworkStack["interfaces"]["createTap"]>>) {
  const w = tap.writable.getWriter();
  const got: ReturnType<typeof parseEthernet>[] = [];
  // The fixture pump runs independently; unhandled failures still fail the test.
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
              dest: required(p.eth, "ARP frame has an Ethernet header").src,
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
      } else if (p.udp) {
        got.push(p);
      }
    }
  })();
  return { w, got };
}

test("a guest UDP datagram forwards out wan0 and the Wisp reply routes back (pc#714)", async () => {
  const stack = await tcpip.createStack();
  const wanTun = await stack.interfaces.createTun({});
  await wanTun.addAddress(`${WAN_ROUTER_IP}/32`);
  stack.routes.add({ destination: "0.0.0.0/0", via: wanTun });
  const guestTap = await stack.interfaces.createTap({ mac: GUEST_MAC });
  await stack.interfaces.createBridge({ ports: [guestTap], mac: GW_MAC, ip: "10.0.2.1/24" });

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

  // Guest → internet: an off-LAN UDP datagram (e.g. DNS to a foreign resolver)
  // sent to the gateway MAC. lwIP must FORWARD it out the TUN (the fix) — before
  // pc#714's 0004 patch it was swallowed locally and never reached the slirp.
  const query = new Uint8Array([0x12, 0x34, 0x00, 0x01]);
  await guest.w.write(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV4, src: hexMac(GUEST_MAC), dest: hexMac(GW_MAC) },
      ipv4: { proto: IPV4_PROTO_UDP, src: ip(GUEST_IP), dest: ip("1.1.1.1") },
      udp: { sport: 40000, dport: 53, data: query },
    }),
  );
  await sleep(200);

  // The terminator re-originated it as a Wisp UDP stream to the real destination.
  expect(fc.opened.length).toBe(1);
  expect(fc.opened[0]).toMatchObject({ type: "udp", host: "1.1.1.1", port: 53 });
  expect([...fc.opened[0].stream.sent[0]]).toEqual([...query]);

  // Internet → guest: a reply on the Wisp stream is routed back to the guest.
  const reply = new Uint8Array([0x12, 0x34, 0x81, 0x80, 0xde, 0xad]);
  required(fc.opened[0].stream.onData, "Forwarder installs a reply handler")(reply);
  await sleep(200);
  const back = guest.got.filter(
    (p) =>
      p.udp && d4(required(p.ipv4, "UDP reply is IPv4").dest) === GUEST_IP && p.udp.sport === 53,
  );
  expect(back.length).toBeGreaterThan(0);
  expect([
    ...required(required(back.at(-1), "Guest received the reply").udp, "Reply contains UDP").data,
  ]).toEqual([...reply]);

  wan.disable();
}, 15000);
