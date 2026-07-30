// dns.ts — resolve name-<fullkey>.<zone> / <fullkey>.pk.<zone> → AAAA.
// No roster: the key is in the label. Also answers service labels under a
// zone (irc.buzz.internal / aim.buzz.internal) as the gateway.

import {
  toIpv6,
  pubkeyFromDnsLabel,
  pubkeyFromSplitDnsRest,
  normalizePubkeyHex,
  splitPubkeyDnsLabels,
  pubkeyHexLen,
} from "../yore6-addr.ts";
import { bindingForDnsZone, listProxyDnsZones } from "./registry.ts";

/** Well-known service host labels under a proxy zone → gateway (not yore6). */
const ZONE_SERVICE_LABELS = new Set(["irc", "aim", "oscar"]);

/**
 * Guest-facing http URL for a key-addressed node (Settings / share sheet).
 * Form: `http://{name}-{fullkey}.{zone}/` for 32-hex keys.
 * For 64-hex (buzz): `http://{name}-{32}.{32}.{zone}/`.
 */
export function formatProxyNodeUrl(opts: {
  hostname: string;
  pubkey: string;
  zone: string;
}): string {
  const zone = String(opts.zone || "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!zone) throw new Error("formatProxyNodeUrl: zone required");

  const key = normalizePubkeyHex(opts.pubkey);
  let name = String(opts.hostname || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (key.length === 64) {
    const { a, b } = splitPubkeyDnsLabels(key);
    // First label: name-a (max 63). a is 32 → name ≤ 30.
    const maxName = 63 - 1 - 32;
    if (name.length > maxName) {
      name = name.slice(0, maxName).replace(/-+$/, "");
    }
    if (!name) return `http://${a}.${b}.pk.${zone}/`;
    return `http://${name}-${a}.${b}.${zone}/`;
  }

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
 * AAAA → yore6 address for name-<key> labels, or LAN gateway for the zone apex
 * and service labels (irc/aim).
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

  // Zone apex → directory / gateway on both stacks.
  if (n === zone) {
    if (type === "A") return { type: "A", ip: gatewayIp, ttl: 60 };
    if (type === "AAAA") return { type: "AAAA", ip: gatewayIp6, ttl: 60 };
    return undefined;
  }

  const rest = n.slice(0, n.length - zone.length - 1);

  // Service labels: irc.buzz.internal / aim.buzz.internal → gateway.
  if (!rest.includes(".") && ZONE_SERVICE_LABELS.has(rest)) {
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
    const expectLen = pubkeyHexLen(binding.identity);
    const key = normalizePubkeyHex(parsed.pubkey, expectLen);
    const ip = toIpv6(binding.identity, key);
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

  // Service labels are not key addresses.
  if (!rest.includes(".") && ZONE_SERVICE_LABELS.has(rest)) return null;

  // `…pk.<zone>` forms: `<32>.pk`, `<32>.<32>.pk`
  if (rest.endsWith(".pk")) {
    const withoutPk = rest.slice(0, -3);
    if (!withoutPk.includes(".")) {
      const pubkey = pubkeyFromDnsLabel(withoutPk);
      if (pubkey) return { zone, pubkey };
      return null;
    }
    const pubkey = pubkeyFromSplitDnsRest(rest);
    if (pubkey) return { zone, pubkey };
    return null;
  }

  // Split 64-hex: `name-<32>.<32>`, `<32>.<32>`
  if (rest.includes(".")) {
    const pubkey = pubkeyFromSplitDnsRest(rest);
    if (!pubkey) return null;
    const left = rest.split(".")[0]!;
    const m = /^(.+)-[0-9a-f]{32}$/.exec(left);
    return { zone, pubkey, display: m?.[1] };
  }

  // single label `name-<fullkey>` or bare fullkey under zone (32-hex)
  const pubkey = pubkeyFromDnsLabel(rest);
  if (!pubkey) return null;
  const keyLen = pubkey.length;
  const display = rest.length > keyLen + 1 ? rest.slice(0, rest.length - keyLen - 1) : undefined;
  return { zone, pubkey, display };
}
