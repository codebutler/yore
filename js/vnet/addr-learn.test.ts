// addr-learn.test.ts — the passive guest address learner (plan L5).
// Frames are built with the real wan/codecs encoder (same construction pattern
// as wan/ipv6-ra.test.ts), so the learner is exercised against byte-real
// ethernet/IPv6/ICMPv6 frames, not hand-crafted stubs.

import { test, expect } from "bun:test";
import { createAddrLearner, ADDR_MAX_AGE_MS } from "./addr-learn.ts";
import {
  createEthEncoderBuf,
  formatIp,
  makePacket,
  parseIpv6Text as ip6,
  parseIp,
  solicitedNodeMulticast,
  ETHERTYPE_IPV4,
  ETHERTYPE_IPV6,
  IPV6_NEXT_ICMPV6,
  IPV6_NEXT_UDP,
  IPV4_PROTO_UDP,
  ICMPV6_NEIGHBOR_SOLICIT,
  ICMPV6_NEIGHBOR_ADVERT,
} from "./wan/codecs.ts";

const enc = createEthEncoderBuf();
/** Canonical (formatIp-compressed) text for an IPv6 literal — what the learner emits. */
const c = (s: string) => formatIp(ip6(s));
const GUEST_MAC = Uint8Array.of(0x52, 0x54, 0x00, 0xcb, 0x02, 0x01);
const GW_MAC = Uint8Array.of(0x52, 0x54, 0x00, 0xcb, 0x00, 0x01);
const GUEST_MAC_TEXT = "52:54:00:cb:02:01";

function v6Udp(src: string, dest = "fdcb:0:0:2::1"): Uint8Array {
  return new Uint8Array(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV6, src: GUEST_MAC, dest: GW_MAC },
      ipv6: { nextHeader: IPV6_NEXT_UDP, src: ip6(src), dest: ip6(dest) },
      udp: { sport: 1234, dport: 53, data: Uint8Array.of(1, 2, 3) },
    }),
  );
}

function v4Udp(src: string): Uint8Array {
  return new Uint8Array(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV4, src: GUEST_MAC, dest: GW_MAC },
      ipv4: { proto: IPV4_PROTO_UDP, src: parseIp(src), dest: parseIp("10.0.2.1") },
      udp: { sport: 1234, dport: 53, data: Uint8Array.of(1) },
    }),
  );
}

/** NS/NA body: reserved(4) + target(16); options omitted (valid per RFC 4861). */
function ndp(type: number, src: string, target: string): Uint8Array {
  const data = new Uint8Array(20);
  data.set(ip6(target), 4);
  const dest =
    type === ICMPV6_NEIGHBOR_SOLICIT ? solicitedNodeMulticast(ip6(target)) : ip6("ff02::1");
  return new Uint8Array(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV6, src: GUEST_MAC, dest: GW_MAC },
      ipv6: { nextHeader: IPV6_NEXT_ICMPV6, src: ip6(src), dest, hopLimit: 255 },
      icmp: { type, code: 0, data },
    }),
  );
}

function learnerAt(times: { t: number }) {
  return createAddrLearner({ now: () => times.t });
}

test("learns plain IPv6 source addresses, bucketing link-local separately", () => {
  const l = learnerAt({ t: 1000 });
  l.learn(v6Udp("fdcb:0:0:2:1234:5678:9abc:def0"));
  l.learn(v6Udp("fe80::5054:ff:fecb:201"));
  const snap = l.snapshot();
  expect(snap.length).toBe(1);
  expect(snap[0].mac).toBe(GUEST_MAC_TEXT);
  expect(snap[0].ip6).toEqual([c("fdcb:0:0:2:1234:5678:9abc:def0")]);
  expect(snap[0].ip6LinkLocal).toEqual([c("fe80::5054:ff:fecb:201")]);
  expect(snap[0].ip4).toEqual([]);
  expect(snap[0].lastSeen).toBe(1000);
});

test("learns IPv4 source addresses; rejects unspecified and multicast sources", () => {
  const l = learnerAt({ t: 0 });
  l.learn(v4Udp("10.0.2.15"));
  l.learn(v4Udp("0.0.0.0")); // DHCP discover — no address yet
  l.learn(v4Udp("224.0.0.251")); // mDNS multicast source (bogus, must not learn)
  l.learn(v6Udp("::")); // unspecified v6
  l.learn(v6Udp("ff02::1")); // multicast v6 source (bogus)
  const snap = l.snapshot();
  expect(snap.length).toBe(1);
  expect(snap[0].ip4).toEqual(["10.0.2.15"]);
  expect(snap[0].ip6).toEqual([]);
  expect(snap[0].ip6LinkLocal).toEqual([]);
});

test("DAD NS (source ::) learns the claimed target", () => {
  const l = learnerAt({ t: 0 });
  l.learn(ndp(ICMPV6_NEIGHBOR_SOLICIT, "::", "fdcb:0:0:2:aaaa::1"));
  const snap = l.snapshot();
  expect(snap.length).toBe(1);
  expect(snap[0].ip6).toEqual([c("fdcb:0:0:2:aaaa::1")]);
});

test("non-DAD NS does NOT learn the (foreign) target, only the source", () => {
  const l = learnerAt({ t: 0 });
  // Guest looks up the gateway: target is the GATEWAY's address, not the guest's.
  l.learn(ndp(ICMPV6_NEIGHBOR_SOLICIT, "fe80::5054:ff:fecb:201", "fdcb:0:0:2::1"));
  const snap = l.snapshot();
  expect(snap[0].ip6).toEqual([]);
  expect(snap[0].ip6LinkLocal).toEqual([c("fe80::5054:ff:fecb:201")]);
});

test("NA learns the target (sender's own address)", () => {
  const l = learnerAt({ t: 0 });
  l.learn(ndp(ICMPV6_NEIGHBOR_ADVERT, "fe80::5054:ff:fecb:201", "fdcb:0:0:2:bbbb::2"));
  const snap = l.snapshot();
  expect(snap[0].ip6).toEqual([c("fdcb:0:0:2:bbbb::2")]);
  expect(snap[0].ip6LinkLocal).toEqual([c("fe80::5054:ff:fecb:201")]);
});

test("dedupes repeated observations", () => {
  const l = learnerAt({ t: 0 });
  for (let i = 0; i < 5; i++) l.learn(v6Udp("fdcb:0:0:2::42"));
  for (let i = 0; i < 5; i++) l.learn(v4Udp("10.0.2.15"));
  const snap = l.snapshot();
  expect(snap.length).toBe(1);
  expect(snap[0].ip6).toEqual([c("fdcb:0:0:2::42")]);
  expect(snap[0].ip4).toEqual(["10.0.2.15"]);
});

test("ignores non-IP ethertypes and runt frames", () => {
  const l = learnerAt({ t: 0 });
  const arp = new Uint8Array(42);
  arp[12] = 0x08;
  arp[13] = 0x06; // ARP ethertype
  l.learn(arp);
  l.learn(new Uint8Array(10)); // runt
  expect(l.snapshot()).toEqual([]);
});

test("evicts addresses not seen for maxAge; refreshed addresses survive", () => {
  const times = { t: 0 };
  const l = learnerAt(times);
  l.learn(v6Udp("fdcb:0:0:2::a"));
  l.learn(v6Udp("fdcb:0:0:2::b"));
  times.t = ADDR_MAX_AGE_MS - 1000;
  l.learn(v6Udp("fdcb:0:0:2::b")); // refresh b only
  times.t = ADDR_MAX_AGE_MS + 1000;
  const snap = l.snapshot();
  expect(snap.length).toBe(1);
  expect(snap[0].ip6).toEqual([c("fdcb:0:0:2::b")]);
  // Once every address a MAC had is stale, the whole entry disappears.
  times.t = ADDR_MAX_AGE_MS * 3;
  expect(l.snapshot()).toEqual([]);
});

test("tracks multiple MACs independently", () => {
  const l = learnerAt({ t: 0 });
  l.learn(v6Udp("fdcb:0:0:2::1:1"));
  const otherMac = Uint8Array.of(0x52, 0x54, 0x00, 0xcb, 0x02, 0x02);
  const frame = new Uint8Array(
    makePacket(enc, {
      eth: { ethertype: ETHERTYPE_IPV6, src: otherMac, dest: GW_MAC },
      ipv6: { nextHeader: IPV6_NEXT_UDP, src: ip6("fdcb:0:0:2::2:2"), dest: ip6("fdcb:0:0:2::1") },
      udp: { sport: 1, dport: 2, data: new Uint8Array(0) },
    }),
  );
  l.learn(frame);
  const snap = l.snapshot();
  expect(snap.length).toBe(2);
  const byMac = new Map(snap.map((e) => [e.mac, e]));
  expect(byMac.get(GUEST_MAC_TEXT)?.ip6).toEqual([c("fdcb:0:0:2::1:1")]);
  expect(byMac.get("52:54:00:cb:02:02")?.ip6).toEqual([c("fdcb:0:0:2::2:2")]);
});
