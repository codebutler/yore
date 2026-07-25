// dns.ts — resolve name-<fullkey>.<zone> / <fullkey>.pk.<zone> → AAAA.
// No roster: the key is in the label.

import { toIpv6, pubkeyFromDnsLabel } from "../cb6-addr.ts";
import { bindingForDnsZone, listProxyDnsZones } from "./registry.ts";

export interface DnsAnswer {
  type: "AAAA";
  ip: string;
  ttl: number;
}

/**
 * Try to answer a DNS query for a proxy plugin zone.
 * Returns undefined → caller may NXDOMAIN or forward.
 */
export function answerProxyDns(name: string, type: string): DnsAnswer | undefined {
  if (type !== "AAAA" && type !== "A") return undefined;
  // A records: no IPv4 for cb6 names.
  if (type === "A") {
    if (isProxyDnsName(name)) return undefined; // NXDOMAIN (authoritative empty)
    return undefined;
  }

  const parsed = parseProxyDnsName(name);
  if (!parsed) return undefined;

  const binding = bindingForDnsZone(parsed.zone);
  if (!binding) return undefined;

  try {
    const ip = toIpv6(binding.identity, parsed.pubkey);
    return { type: "AAAA", ip, ttl: 60 };
  } catch {
    return undefined;
  }
}

/** True if name is under a registered proxy zone (even if label is invalid). */
export function isProxyDnsName(name: string): boolean {
  return parseProxyDnsName(name) != null || zoneOf(name) != null;
}

export function looksLikeProxyZoneName(name: string): boolean {
  const zone = zoneOf(name);
  return zone != null && listProxyDnsZones().includes(zone);
}

function zoneOf(name: string): string | null {
  const n = name.toLowerCase().replace(/\.$/, "");
  for (const zone of listProxyDnsZones()) {
    if (n === zone || n.endsWith("." + zone)) return zone;
  }
  return null;
}

export function parseProxyDnsName(
  name: string,
): { zone: string; pubkey: string; display?: string } | null {
  const n = name.toLowerCase().replace(/\.$/, "");
  const zone = zoneOf(n);
  if (!zone) return null;
  if (n === zone) return null;

  const rest = n.slice(0, n.length - zone.length - 1); // strip ".$zone"

  // `<fullkey>.pk.<zone>`
  if (rest.endsWith(".pk")) {
    const label = rest.slice(0, -3);
    if (!label.includes(".")) {
      const pubkey = pubkeyFromDnsLabel(label);
      if (pubkey) return { zone, pubkey };
    }
    return null;
  }

  // single label `name-<fullkey>` or bare fullkey under zone (discouraged)
  if (rest.includes(".")) return null;
  const pubkey = pubkeyFromDnsLabel(rest);
  if (!pubkey) return null;
  const display = rest.length > 33 ? rest.slice(0, rest.length - 33) : undefined;
  return { zone, pubkey, display };
}
