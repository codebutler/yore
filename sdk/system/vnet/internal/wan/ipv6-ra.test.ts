import { loadTcpipTestModule, type TcpipTestModule } from "../tcpip-test.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
// Integration: the LAN bridge emits IPv6 Router Advertisements so guests can
// SLAAC onto fdcb:0:0:2::/64 and install a default route via the bridge
// link-local. Proves (a) an unsolicited RA lands on a guest tap at bridge-create
// and (b) a Router Solicitation is answered with another RA. Real vendored
// tcpip.wasm.

import { test, expect, beforeAll } from "bun:test";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  formatIp,
  ETHERTYPE_IPV6,
  IPV6_NEXT_ICMPV6,
  ICMPV6_ROUTER_SOLICIT,
  ICMPV6_ROUTER_ADVERT,
  type ParsedPacket,
} from "./codecs.ts";
import { parseIpv6Text as ip6 } from "./codecs.ts";

const GW_MAC = "52:54:00:cb:00:01";
const GUEST_MAC = "52:54:00:cb:02:01";
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = createEthEncoderBuf();

/** All-nodes / all-routers ethernet multicast (RFC 2464). */
const ETH_ALL_NODES = Uint8Array.of(0x33, 0x33, 0x00, 0x00, 0x00, 0x01);
const ETH_ALL_ROUTERS = Uint8Array.of(0x33, 0x33, 0x00, 0x00, 0x00, 0x02);
const IP6_ALL_ROUTERS = ip6("ff02::2");
const ULA_PREFIX = ip6("fdcb:0:0:2::");

type Tap = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
};
let tcpip: TcpipTestModule;

beforeAll(async () => {
  tcpip = await loadTcpipTestModule();
});

function collectFrames(tap: Tap) {
  const got: ParsedPacket[] = [];
  const w = tap.writable.getWriter();
  void (async () => {
    const r = tap.readable.getReader();
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      got.push(parseEthernet(value));
    }
  })();
  return { w, got };
}

function isRa(p: ParsedPacket): boolean {
  return !!(p.ipv6 && p.icmp && p.icmp.type === ICMPV6_ROUTER_ADVERT);
}

/** Prefix Info option (type 3) — return the 16-byte prefix or null. */
function raPrefix(p: ParsedPacket): Uint8Array | null {
  if (!isRa(p) || !p.icmp) return null;
  // RA body after the 4-byte icmp type/code/csum is: cur_hop(1) flags(1)
  // lifetime(2) reachable(4) retrans(4) = 12 bytes, then options.
  // parseIcmp already stripped the 4-byte header into icmp.data.
  const body = p.icmp.data;
  let o = 12; // skip fixed RA fields inside icmp.data
  while (o + 2 <= body.length) {
    const type = body[o];
    const len = body[o + 1] * 8;
    if (len < 8 || o + len > body.length) break;
    if (type === 3 && len >= 32) {
      return body.subarray(o + 16, o + 32);
    }
    o += len;
  }
  return null;
}

test("bridge emits an unsolicited RA with the ULA prefix on create", async () => {
  const stack = await tcpip.createStack();
  const guestTap = await stack.interfaces.createTap({ mac: GUEST_MAC });
  const guest = collectFrames(guestTap);
  const bridge = await stack.interfaces.createBridge({
    ports: [guestTap],
    mac: GW_MAC,
    ip: "10.0.2.1/24",
  });
  if (!bridge) throw new Error("Expected the LAN bridge fixture");
  await bridge.addAddress("fdcb:0:0:2::1/64");
  await bridge.setRouterAdvertisements({ prefix: "fdcb:0:0:2::/64" });
  // Immediate RA is sent synchronously from create_bridge_interface; give the
  // tap pump a tick to deliver.
  await sleep(80);

  const ras = guest.got.filter(isRa);
  expect(ras.length).toBeGreaterThan(0);
  const ra = ras[0];
  expect(requireFixture(ra.ipv6, "ipv6-ra.test.ts:109: expected ra.ipv6").hopLimit).toBe(255);
  // Source is the bridge link-local (fe80::… from EUI-64 of GW_MAC).
  expect(
    formatIp(requireFixture(ra.ipv6, "ipv6-ra.test.ts:111: expected ra.ipv6").src).startsWith(
      "fe80:",
    ),
  ).toBe(true);
  // Dest is all-nodes ff02::1.
  expect(formatIp(requireFixture(ra.ipv6, "ipv6-ra.test.ts:113: expected ra.ipv6").dest)).toBe(
    "ff02::1",
  );
  // Router lifetime (bytes 2-3 of icmp.data) must be non-zero so guests install
  // a default route.
  const lifetime =
    (requireFixture(ra.icmp, "ipv6-ra.test.ts:116: expected ra.icmp").data[2] << 8) |
    requireFixture(ra.icmp, "ipv6-ra.test.ts:116: expected ra.icmp").data[3];
  expect(lifetime).toBeGreaterThan(0);
  const prefix = raPrefix(ra);
  expect(prefix).not.toBeNull();
  expect([
    ...requireFixture(prefix, "ipv6-ra.test.ts:120: expected prefix").subarray(0, 8),
  ]).toEqual([...ULA_PREFIX.subarray(0, 8)]);
  await bridge.setRouterAdvertisements(null);
});

test("Router Solicitation is answered with an RA", async () => {
  const stack = await tcpip.createStack();
  const guestTap = await stack.interfaces.createTap({ mac: GUEST_MAC });
  const guest = collectFrames(guestTap);
  const bridge = await stack.interfaces.createBridge({
    ports: [guestTap],
    mac: GW_MAC,
    ip: "10.0.2.1/24",
  });
  if (!bridge) throw new Error("Expected the LAN bridge fixture");
  await bridge.addAddress("fdcb:0:0:2::1/64");
  await bridge.setRouterAdvertisements({ prefix: "fdcb:0:0:2::/64" });
  await sleep(80);
  const before = guest.got.filter(isRa).length;

  // Minimal RS (type 133) from the guest's link-local-ish ULA to ff02::2.
  // Reserved 4 bytes after the icmp header; no SLLAO required when src is set.
  const guestLl = ip6("fe80::5054:ff:fecb:201"); // EUI-64-ish of GUEST_MAC
  await guest.w.write(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV6, src: hexMac(GUEST_MAC), dest: ETH_ALL_ROUTERS },
      ipv6: {
        nextHeader: IPV6_NEXT_ICMPV6,
        src: guestLl,
        dest: IP6_ALL_ROUTERS,
        hopLimit: 255,
      },
      icmp: { type: ICMPV6_ROUTER_SOLICIT, code: 0, data: new Uint8Array(4) },
    }),
  );
  await sleep(120);

  const after = guest.got.filter(isRa);
  expect(after.length).toBeGreaterThan(before);
  // Fresh RA still carries the ULA prefix.
  expect(
    raPrefix(requireFixture(after.at(-1), "ipv6-ra.test.ts:158: expected after.at(-1)")),
  ).not.toBeNull();
  expect([
    ...requireFixture(
      raPrefix(requireFixture(after.at(-1), "ipv6-ra.test.ts:159: expected after.at(-1)")),
      "ipv6-ra.test.ts:159: expected raPrefix(after.at(-1)!)",
    ).subarray(0, 8),
  ]).toEqual([...ULA_PREFIX.subarray(0, 8)]);
  // And still ethertype-multicast to all-nodes (or unicast back — either is fine;
  // our sender always uses all-nodes).
  void ETH_ALL_NODES;
  await bridge.setRouterAdvertisements(null);
});

test("disableRouterAdvertisements stops further RAs (including RS replies)", async () => {
  const stack = await tcpip.createStack();
  const guestTap = await stack.interfaces.createTap({ mac: GUEST_MAC });
  const guest = collectFrames(guestTap);
  const bridge = await stack.interfaces.createBridge({
    ports: [guestTap],
    mac: GW_MAC,
    ip: "10.0.2.1/24",
  });
  if (!bridge) throw new Error("Expected the LAN bridge fixture");
  await bridge.addAddress("fdcb:0:0:2::1/64");
  await bridge.setRouterAdvertisements({ prefix: "fdcb:0:0:2::/64" });
  await sleep(80);
  expect(guest.got.filter(isRa).length).toBeGreaterThan(0);

  await bridge.setRouterAdvertisements(null);
  await sleep(50);
  const afterDisable = guest.got.filter(isRa).length;

  const guestLl = ip6("fe80::5054:ff:fecb:201");
  await guest.w.write(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV6, src: hexMac(GUEST_MAC), dest: ETH_ALL_ROUTERS },
      ipv6: {
        nextHeader: IPV6_NEXT_ICMPV6,
        src: guestLl,
        dest: IP6_ALL_ROUTERS,
        hopLimit: 255,
      },
      icmp: { type: ICMPV6_ROUTER_SOLICIT, code: 0, data: new Uint8Array(4) },
    }),
  );
  await sleep(150);
  expect(guest.got.filter(isRa).length).toBe(afterDisable);
});
