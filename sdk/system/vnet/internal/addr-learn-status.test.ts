import { required as requireFixture } from "../../../std/testing/required.ts";
// addr-learn-status.test.ts — L5 wiring: a guest frame written into an attached
// port is tee'd through the per-port learner, and the learned addresses surface
// on getStatus().ports[].addrs (link-local omitted there, available via
// getPortAddrs). Drives the REAL vnet service against the real tcpip.js stack.
import { test, expect, beforeAll, afterEach } from "bun:test";
import type * as Vnet from "../../vnet.ts";
import {
  createEthEncoderBuf,
  makePacket,
  formatIp,
  parseIpv6Text as ip6,
  ETHERTYPE_IPV6,
  IPV6_NEXT_UDP,
} from "./wan/codecs.ts";

let vnet: typeof Vnet;
beforeAll(async () => {
  vnet = await import("../../vnet.ts");
});

afterEach(async () => {
  if (vnet.isEnabled()) await vnet.disable({ persist: false });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("guest frames populate getStatus().ports[].addrs; link-local via getPortAddrs", async () => {
  await vnet.enable({ persist: false });

  const guestMac = Uint8Array.of(0x52, 0x54, 0x00, 0xcb, 0x01, 0x01);
  const gwMac = Uint8Array.of(0x52, 0x54, 0x00, 0xcb, 0x00, 0x01);
  const enc = createEthEncoderBuf();
  const frameFrom = (src: string) =>
    new Uint8Array(
      makePacket(enc, {
        eth: { ethertype: ETHERTYPE_IPV6, src: guestMac, dest: gwMac },
        ipv6: { nextHeader: IPV6_NEXT_UDP, src: ip6(src), dest: ip6("fdcb:0:0:2::1") },
        udp: { sport: 1234, dport: 9, data: Uint8Array.of(1) },
      }),
    );

  let emit: ((f: Uint8Array) => void) | null = null;
  const stream = {
    readable: new ReadableStream<Uint8Array>({
      start(controller) {
        emit = (f) => {
          controller.enqueue(f);
        };
      },
    }),
    writable: new WritableStream<Uint8Array>({ write() {} }),
  };
  const handle = vnet.addPort(stream, { mac: "52:54:00:cb:01:01" });

  const ula = "fdcb:0:0:2:1111::7";
  const linkLocal = "fe80::5054:ff:fecb:101";
  requireFixture(emit, "addr-learn-status.test.ts:56: expected emit")(frameFrom(ula));
  requireFixture(emit, "addr-learn-status.test.ts:57: expected emit")(frameFrom(linkLocal));
  await sleep(50); // let the tee + tap pump drain

  const port = vnet.getStatus().ports.find((p) => p.id === handle.id);
  expect(port).toBeDefined();
  expect(requireFixture(port, "addr-learn-status.test.ts:61: expected port").addrs.ip6).toEqual([
    formatIp(ip6(ula)),
  ]);
  expect(requireFixture(port, "addr-learn-status.test.ts:62: expected port").addrs.ip4).toEqual([]);
  // Link-local is deliberately absent from the status shape…
  expect(
    JSON.stringify(requireFixture(port, "addr-learn-status.test.ts:64: expected port").addrs),
  ).not.toContain("fe80");
  // …but the full per-MAC snapshot carries it.
  const full = vnet.getPortAddrs(handle.id);
  expect(full).not.toBeNull();
  expect(requireFixture(full, "addr-learn-status.test.ts:68: expected full")[0].mac).toBe(
    "52:54:00:cb:01:01",
  );
  expect(
    requireFixture(full, "addr-learn-status.test.ts:69: expected full")[0].ip6LinkLocal,
  ).toEqual([formatIp(ip6(linkLocal))]);

  handle.detach();
  expect(vnet.getPortAddrs(handle.id)).toBeNull();
  await vnet.disable({ persist: false });
});
