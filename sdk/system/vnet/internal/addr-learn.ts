// addr-learn.ts — passive per-port guest address learning (plan L5).
//
// The host must know which addresses live behind each guest tap to answer DNS
// for VMs and to terminate inbound cross-pc connects. SLAAC privacy extensions
// (RFC 4941/7217) make guest IIDs unpredictable, so we LEARN instead of
// predicting: every guest→bridge frame is glanced at and the source MAC's
// addresses are recorded from
//   - plain IPv4/IPv6 source addresses (unspecified + multicast ignored), and
//   - NDP Neighbor Solicitation/Advertisement TARGET addresses — including DAD
//     probes, whose IPv6 source is `::` and would otherwise teach us nothing.
// IPv6 link-local (fe80::/10) is recorded SEPARATELY from ULA/global so status
// consumers can omit it by default.
//
// Pure browser-free leaf (bun-tested): no DOM, no network, nothing touched at
// module load; frame parsing reuses ./wan/codecs.ts. The clock is injectable —
// the factory takes `now()` returning epoch ms, defaulting to sdk/std/time.ts's
// pinned-year clock (headless-importable; only deltas are compared, so the
// year pin is irrelevant here). Never Date.now() directly — tests control time
// by injecting `now`.

import { now as systemNow } from "../../../std/time.ts";
import {
  parseEthernet,
  formatIp,
  ETHERTYPE_IPV4,
  ETHERTYPE_IPV6,
  ICMPV6_NEIGHBOR_SOLICIT,
  ICMPV6_NEIGHBOR_ADVERT,
} from "./wan/codecs.ts";

/** Drop an address not seen for this long (checked lazily on snapshot()). */
export const ADDR_MAX_AGE_MS = 10 * 60 * 1000;

export interface AddrLearnEntry {
  mac: string;
  ip4: string[];
  ip6: string[];
  ip6LinkLocal: string[];
  /** Most recent learn() timestamp for this MAC (epoch ms via the injected clock). */
  lastSeen: number;
}

export interface AddrLearner {
  /** Glance at one guest→bridge ethernet frame; cheap no-op for non-IP ethertypes. */
  learn(frame: Uint8Array): void;
  /** Per-MAC address sets, stale addresses evicted (ADDR_MAX_AGE_MS). */
  snapshot(): AddrLearnEntry[];
}

interface MacEntry {
  ip4: Map<string, number>; // addr text → last seen
  ip6: Map<string, number>;
  ip6LinkLocal: Map<string, number>;
  lastSeen: number;
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

function byteAt(bytes: Uint8Array, index: number): number {
  const byte = bytes[index];
  if (byte === undefined) throw new RangeError(`Address frame byte ${String(index)} is missing`);
  return byte;
}

function hexAt(index: number): string {
  const value = HEX[index];
  if (value === undefined) throw new RangeError(`MAC byte ${String(index)} is out of range`);
  return value;
}

function formatMac(bytes: Uint8Array): string {
  if (bytes.length !== 6) throw new RangeError("A MAC address must contain six bytes");
  return `${hexAt(byteAt(bytes, 0))}:${hexAt(byteAt(bytes, 1))}:${hexAt(byteAt(bytes, 2))}:${hexAt(byteAt(bytes, 3))}:${hexAt(byteAt(bytes, 4))}:${hexAt(byteAt(bytes, 5))}`;
}

function isUnspecified(addr: Uint8Array): boolean {
  for (let i = 0; i < addr.length; i++) if (byteAt(addr, i) !== 0) return false;
  return true;
}

export function createAddrLearner(
  opts: { now?: () => number; maxAgeMs?: number } = {},
): AddrLearner {
  const now = opts.now ?? (() => systemNow());
  const maxAgeMs = opts.maxAgeMs ?? ADDR_MAX_AGE_MS;
  const macs = new Map<string, MacEntry>();

  function entryFor(mac: string, ts: number): MacEntry {
    let e = macs.get(mac);
    if (!e) {
      e = { ip4: new Map(), ip6: new Map(), ip6LinkLocal: new Map(), lastSeen: ts };
      macs.set(mac, e);
    }
    e.lastSeen = ts;
    return e;
  }

  /** Record a 16-byte IPv6 address, bucketed link-local vs ULA/global. */
  function recordIp6(addr: Uint8Array, e: MacEntry, ts: number): void {
    if (byteAt(addr, 0) === 0xff) return; // multicast ff00::/8
    if (isUnspecified(addr)) return; // ::
    const linkLocal = byteAt(addr, 0) === 0xfe && (byteAt(addr, 1) & 0xc0) === 0x80; // fe80::/10
    (linkLocal ? e.ip6LinkLocal : e.ip6).set(formatIp(addr), ts);
  }

  function learn(frame: Uint8Array): void {
    // Hot path: bail on non-IP ethertypes (ARP, LLDP, …) before any parsing.
    if (frame.length < 34) return;
    const ethertype = (byteAt(frame, 12) << 8) | byteAt(frame, 13);
    if (ethertype !== ETHERTYPE_IPV4 && ethertype !== ETHERTYPE_IPV6) return;

    const p = parseEthernet(frame);
    const eth = p.eth;
    if (!eth) return;
    const ts = now();
    if (p.ipv4) {
      const src = p.ipv4.src;
      if (byteAt(src, 0) >= 224) return; // multicast (224-239) / reserved / broadcast
      if (isUnspecified(src)) return; // 0.0.0.0 (DHCP discover)
      const ethernet = p.eth;
      if (!ethernet) return;
      const e = entryFor(formatMac(ethernet.src), ts);
      e.ip4.set(formatIp(src), ts);
      return;
    }
    if (!p.ipv6) return;
    const ethernet = p.eth;
    if (!ethernet) return;
    const e = entryFor(formatMac(ethernet.src), ts);
    recordIp6(p.ipv6.src, e, ts);
    // NDP target learning. An NA's target is the SENDER's own address; an
    // NS's target is the address being LOOKED UP — someone else's, unless the
    // source is `::` (DAD), where the sender is claiming the target. So: learn
    // NA targets always, NS targets only for DAD (a non-DAD NS's useful signal
    // is its source address, already recorded above).
    // icmp.data (header stripped) = reserved(4) + target(16) + options.
    const icmp = p.icmp;
    if (icmp && icmp.data.length >= 20) {
      const dad = icmp.type === ICMPV6_NEIGHBOR_SOLICIT && isUnspecified(p.ipv6.src);
      if (icmp.type === ICMPV6_NEIGHBOR_ADVERT || dad) {
        recordIp6(icmp.data.subarray(4, 20), e, ts);
      }
    }
  }

  function snapshot(): AddrLearnEntry[] {
    const cutoff = now() - maxAgeMs;
    const out: AddrLearnEntry[] = [];
    for (const [mac, e] of macs) {
      const keep = (m: Map<string, number>) => {
        for (const [addr, seen] of m) if (seen < cutoff) m.delete(addr);
        return [...m.keys()];
      };
      const ip4 = keep(e.ip4);
      const ip6 = keep(e.ip6);
      const ip6LinkLocal = keep(e.ip6LinkLocal);
      if (!ip4.length && !ip6.length && !ip6LinkLocal.length) {
        macs.delete(mac);
        continue;
      }
      out.push({ mac, ip4, ip6, ip6LinkLocal, lastSeen: e.lastSeen });
    }
    return out;
  }

  return { learn, snapshot };
}
