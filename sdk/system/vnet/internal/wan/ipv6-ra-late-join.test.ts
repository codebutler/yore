// Reproduces the Machines attach shape: bridge is created with a pool of
// unleased taps (initial RAs flood into the void), then a guest leases a slot
// later and must get an RA via Router Solicitation. Documents that the host
// path is fine — v86 SLAAC failures were ne2k dropping multicast (see
// vendor/v86/patches/pc-ne2k-multicast.patch), not a missing RS→RA reply.

import { test, expect, beforeAll } from "bun:test";
import {
  createEthEncoderBuf,
  makePacket,
  parseEthernet,
  ETHERTYPE_IPV6,
  IPV6_NEXT_ICMPV6,
  ICMPV6_ROUTER_SOLICIT,
  ICMPV6_ROUTER_ADVERT,
  type ParsedPacket,
} from "./codecs.ts";
import { parseIpv6Text as ip6 } from "./codecs.ts";
import { makeSlot } from "../tap-pool.ts";

const GW_MAC = "52:54:00:cb:00:01";
const GUEST_MAC = "52:54:00:cb:02:01";
const hexMac = (m: string) => Uint8Array.from(m.split(":").map((b) => parseInt(b, 16)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = createEthEncoderBuf();

const ETH_ALL_ROUTERS = Uint8Array.of(0x33, 0x33, 0x00, 0x00, 0x00, 0x02);
const IP6_ALL_ROUTERS = ip6("ff02::2");

type Tap = {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  addAddress(cidr: string): Promise<void>;
  setRouterAdvertisements(options: { prefix: string } | null): Promise<void>;
};
interface TestStack {
  interfaces: {
    createTap(o: { mac: string }): Promise<Tap>;
    createBridge(o: { ports: Tap[]; mac: string; ip: string }): Promise<Tap>;
  };
}
let tcpip: { createStack: () => Promise<TestStack> };

beforeAll(async () => {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  // @ts-expect-error — deleting an optional property for the loader dodge
  delete process.versions.node;
  try {
    tcpip = await import("../../../../../vendor/tcpip/tcpip.mjs");
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
  }
});

function makeGuest() {
  const got: ParsedPacket[] = [];
  let toTap: ((f: Uint8Array) => void) | null = null;
  const guestStream = {
    readable: new ReadableStream<Uint8Array>({
      start(controller) {
        toTap = (f) => controller.enqueue(f);
      },
    }),
    writable: new WritableStream<Uint8Array>({
      write(frame) {
        got.push(parseEthernet(frame));
      },
    }),
  };
  return {
    stream: guestStream,
    got,
    async send(frame: Uint8Array) {
      toTap!(frame);
    },
  };
}

function isRa(p: ParsedPacket): boolean {
  return !!(p.ipv6 && p.icmp && p.icmp.type === ICMPV6_ROUTER_ADVERT);
}

test("late-joining leased guest misses initial RAs (tap-pool drop)", async () => {
  const stack = await tcpip.createStack();
  const poolTap = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:99" });
  const slot = makeSlot(poolTap);
  const bridge = await stack.interfaces.createBridge({
    ports: [poolTap],
    mac: GW_MAC,
    ip: "10.0.2.1/24",
  });
  await bridge.addAddress("fdcb:0:0:2::1/64");
  await bridge.setRouterAdvertisements({ prefix: "fdcb:0:0:2::/64" });
  // Initial RAs fire into the unleased slot and are dropped.
  await sleep(100);

  const guest = makeGuest();
  slot.lease(guest.stream);
  await sleep(50);
  expect(guest.got.filter(isRa).length).toBe(0);
  await bridge.setRouterAdvertisements(null);
});

test("late-joining leased guest gets RA after Router Solicitation", async () => {
  const stack = await tcpip.createStack();
  const poolTap = await stack.interfaces.createTap({ mac: "52:54:00:cb:02:99" });
  const slot = makeSlot(poolTap);
  const bridge = await stack.interfaces.createBridge({
    ports: [poolTap],
    mac: GW_MAC,
    ip: "10.0.2.1/24",
  });
  await bridge.addAddress("fdcb:0:0:2::1/64");
  await bridge.setRouterAdvertisements({ prefix: "fdcb:0:0:2::/64" });
  await sleep(100);

  const guest = makeGuest();
  slot.lease(guest.stream);
  await sleep(30);
  expect(guest.got.filter(isRa).length).toBe(0);

  const guestLl = ip6("fe80::5054:ff:fecb:201");
  await guest.send(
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

  const ras = guest.got.filter(isRa);
  expect(ras.length).toBeGreaterThan(0);
  await bridge.setRouterAdvertisements(null);
});
