// dns.ts — resolve name-<fullkey>.<zone> / <fullkey>.pk.<zone> → AAAA.
// No roster: the key is in the label.

import { toIpv6, pubkeyFromDnsLabel, normalizePubkeyHex } from "../cb6-addr.ts";
import { bindingForDnsZone, listProxyDnsZones } from "./registry.ts";

/**
 * Guest-facing http URL for a key-addressed node (Settings / share sheet).
 * Form: `http://{name}-{fullkey}.{zone}/` — name is display-only; the trailing
 * 32-hex key is identity. Truncates the display name so the DNS label stays
 * ≤ 63 octets.
 */
export function formatProxyNodeUrl(opts: {
  hostname: string;
  pubkey: string;
  zone: string;
}): string {
  const key = normalizePubkeyHex(opts.pubkey);
  const zone = String(opts.zone || "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!zone) throw new Error("formatProxyNodeUrl: zone required");

  let name = String(opts.hostname || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  // DNS label max 63: leave room for "-" + 32-hex key.
  const maxName = 63 - 1 - 32;
  if (name.length > maxName) {
    name = name.slice(0, maxName).replace(/-+$/, "");
  }
  if (!name) return `http://${key}.pk.${zone}/`;
  return `http://${name}-${key}.${zone}/`;
}

export interface DnsAnswer {
  type: "A" | "AAAA";
  ip: string;
  ttl: number;
}

export interface AnswerProxyDnsOpts {
  /** Gateway IPv4 for A records (name-based vhost on :80). */
  gatewayIp?: string;
  /** LAN gateway IPv6 for zone-apex AAAA (directory on ULA :80). */
  gatewayIp6?: string;
}

/**
 * Try to answer a DNS query for a proxy plugin zone.
 * Returns undefined → caller may NXDOMAIN or forward.
 *
 * Dual-stack: A → gateway IPv4 (Host header selects the peer on :80);
 * AAAA → cb6 address for name-<key> labels, or LAN gateway for the zone apex.
 */
export function answerProxyDns(
  name: string,
  type: string,
  opts: AnswerProxyDnsOpts = {},
): DnsAnswer | undefined {
  if (type !== "AAAA" && type !== "A") return undefined;

  const n = name.toLowerCase().replace(/\.$/, "");
  const zone = zoneOf(n);
  if (!zone) return undefined;

  const gatewayIp = opts.gatewayIp || "10.0.2.1";
  const gatewayIp6 = opts.gatewayIp6 || "fdcb:0:0:2::1";

  // Zone apex → directory on the gateway (both stacks).
  if (n === zone) {
    if (type === "A") return { type: "A", ip: gatewayIp, ttl: 60 };
    if (type === "AAAA") return { type: "AAAA", ip: gatewayIp6, ttl: 60 };
    return undefined;
  }

  const parsed = parseProxyDnsName(name);
  if (!parsed) return undefined;

  const binding = bindingForDnsZone(parsed.zone);
  if (!binding) return undefined;

  if (type === "A") {
    return { type: "A", ip: gatewayIp, ttl: 60 };
  }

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
