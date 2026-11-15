import { loadTcpipTestModule, type TcpipTestModule } from "../tcpip-test.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
// forward-checksum.test.ts — the pc#714 forwarded-checksum regression, proven
// against the REAL downstream-fork tcpip.wasm.
//
// The bug: lwIP STABLE-2_2_0's ip4_forward() unconditionally ZEROED the IP and
// L4 checksums of every forwarded packet (its `CHECKSUM_GEN_*` guards are
// compile-time 1 and LWIP_CHECKSUM_CTRL_PER_NETIF is off, so the check collapses
// to `if (1)`), assuming a hardware-offload NIC would refill them on TX. This
// wasm build has NO such NIC, so the slirp's valid SYN/ACK reached the guest with
// both checksums 0x0000 and the guest silently dropped it and re-SYN'd —
// guest TCP internet egress never completed. The integration test only checked a
// SYN/ACK *arrived*, not that it was well-formed, so it passed while real guests
// (Windows XP, Linux) failed. This test closes that gap: it validates the actual
// IP + TCP checksum bytes of the forwarded SYN/ACK the guest receives.
//
// Same fake-Wisp shape as integration.test.ts.

import { test, expect, beforeAll } from "bun:test";
import { enableWan, type WispClientLike, type WanDeps } from "./wan.ts";
import { macBytes, ipBytes, WAN_ROUTER_MAC, WAN_ROUTER_IP } from "../../wan/config.ts";
import type { WispStream, WispStreamType } from "./wisp-client.ts";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ETHERTYPE_IPV4,
  ETHERTYPE_ARP,
  IPV4_PROTO_TCP,
} from "./codecs.ts";

const GW_MAC = "52:54:00:cb:00:01";
const GUEST_MAC = "52:54:00:cb:02:01";
const GUEST_IP = "10.0.2.100";
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const ip = (s: string) => Uint8Array.from(s.split(".").map((b) => parseInt(b, 10)));
const d4 = (a: Uint8Array) => `${String(a[0])}.${String(a[1])}.${String(a[2])}.${String(a[3])}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Tap = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  addAddress(cidr: string): Promise<void>;
};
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
const enc = createEthEncoderBuf();

// One's-complement 16-bit sum over a byte range; a valid checksum sums to 0xffff.
function ones(bytes: Uint8Array): number {
  let s = 0;
  for (let i = 0; i + 1 < bytes.length; i += 2) s += (bytes[i] << 8) | bytes[i + 1];
  if (bytes.length & 1) s += bytes[bytes.length - 1] << 8;
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  return s & 0xffff;
}
const ipCkOk = (p: Uint8Array) => ones(p.subarray(0, (p[0] & 0x0f) * 4)) === 0xffff;
function tcpCkOk(p: Uint8Array): boolean {
  const ihl = (p[0] & 0x0f) * 4;
  const tcp = p.subarray(ihl);
  const buf = new Uint8Array(12 + tcp.length);
  buf.set(p.subarray(12, 20), 0); // src+dst IP
  buf[9] = 6; // protocol
  buf[10] = (tcp.length >> 8) & 0xff;
  buf[11] = tcp.length & 0xff;
  buf.set(tcp, 12);
  return ones(buf) === 0xffff;
}

/** A guest NIC that answers ARP and collects the RAW IP frames it receives. */
function guestNic(tap: Tap) {
  const w = tap.writable.getWriter();
  const got: Uint8Array[] = [];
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
              dest: requireFixture(p.eth, "forward-checksum.test.ts:122: expected p.eth").src,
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
      } else if (p.eth?.ethertype === ETHERTYPE_IPV4) {
        got.push(value.subarray(14)); // raw IP packet (strip the ethernet header)
      }
    }
  })();
  return { w, got };
}

test("the forwarded SYN/ACK the guest receives has valid IP + TCP checksums (pc#714)", async () => {
  const stack = await tcpip.createStack();
  const guestTap = await stack.interfaces.createTap({ mac: GUEST_MAC });
  const wanTun = await stack.interfaces.createTun({});
  await wanTun.addAddress(`${WAN_ROUTER_IP}/32`);
  stack.routes.add({ destination: "0.0.0.0/0", via: wanTun });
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

  // Guest → internet: an off-LAN SYN to the gateway MAC. lwIP forwards it out the
  // TUN; the slirp replies with a SYN/ACK that lwIP forwards back to the guest.
  await guest.w.write(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV4, src: hexMac(GUEST_MAC), dest: hexMac(GW_MAC) },
      ipv4: { proto: IPV4_PROTO_TCP, src: ip(GUEST_IP), dest: ip("104.26.13.82") },
      tcp: { sport: 35218, dport: 443, seq: 1000, ackn: 0, winsize: 64240, syn: true },
    }),
  );
  await sleep(250);

  // The SYN/ACK routed back to the guest: SYN+ACK flags, destined to the guest.
  const synack = guest.got.find(
    (p) =>
      p[9] === 6 &&
      (p[(p[0] & 0x0f) * 4 + 13] & 0x12) === 0x12 &&
      d4(p.subarray(16, 20)) === GUEST_IP,
  );
  expect(synack).toBeTruthy();
  // The regression: before patch 0005 both were 0x0000 (lwIP zeroed them on
  // forward for a hardware-offload NIC that does not exist here) and the guest
  // dropped the frame. The forward path must deliver valid checksums.
  expect(ipCkOk(requireFixture(synack, "forward-checksum.test.ts:188: expected synack"))).toBe(
    true,
  );
  expect(tcpCkOk(requireFixture(synack, "forward-checksum.test.ts:189: expected synack"))).toBe(
    true,
  );
  // Explicitly guard against the exact failure signature (both fields non-zero).
  const ihl =
    (requireFixture(synack, "forward-checksum.test.ts:191: expected synack")[0] & 0x0f) * 4;
  expect(
    (requireFixture(synack, "forward-checksum.test.ts:192: expected synack")[10] << 8) |
      requireFixture(synack, "forward-checksum.test.ts:192: expected synack")[11],
  ).not.toBe(0); // IP checksum field
  expect(
    (requireFixture(synack, "forward-checksum.test.ts:193: expected synack")[ihl + 16] << 8) |
      requireFixture(synack, "forward-checksum.test.ts:193: expected synack")[ihl + 17],
  ).not.toBe(0); // TCP checksum field

  wan.disable();
}, 15000);
