// dns.ts — MagicDNS resolution from the live Tailscale NetMap.
// Pure and headless-safe. Resolves peer/self FQDNs, short MagicDNS labels,
// and Tailscale ExtraRecords to IPv4 (A) or IPv6 (AAAA) addresses.

import type { TailscaleNetMap } from "./types.ts";

export interface TailscaleDnsAnswer {
  readonly ip: string;
  readonly ttl: number;
  readonly type: "A" | "AAAA";
}

const DEFAULT_TTL = 60;

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\.+$/, "");
}

function firstAddress(addresses: readonly string[], type: "A" | "AAAA"): string | null {
  for (const addr of addresses) {
    const isV6 = addr.includes(":");
    if (type === "AAAA" && isV6) return addr;
    if (type === "A" && !isV6) return addr;
  }
  return null;
}

function shortLabelOf(fqdn: string): string {
  const clean = normalizeName(fqdn);
  const dot = clean.indexOf(".");
  return dot >= 0 ? clean.slice(0, dot) : clean;
}

/**
 * Resolve `name` for `type` ("A" or "AAAA") against the Tailscale NetMap.
 * Returns null if Tailscale has no record for that name/type.
 */
export function resolveTailscaleDns(
  name: string,
  type: "A" | "AAAA",
  netMap: TailscaleNetMap | null,
): TailscaleDnsAnswer | null {
  if (!netMap) return null;
  const query = normalizeName(name);
  if (!query) return null;

  // 1. ExtraRecords (explicit tailnet DNS entries).
  if (netMap.extraRecords) {
    for (const rec of netMap.extraRecords) {
      if (normalizeName(rec.name) !== query) continue;
      const recType = rec.type.toUpperCase();
      if (
        recType === type ||
        (recType === "" && (rec.value.includes(":") ? "AAAA" : "A") === type)
      ) {
        return { ip: rec.value, ttl: DEFAULT_TTL, type };
      }
    }
  }

  const suffix = normalizeName(netMap.magicDNSSuffix);
  const isSingleLabel = !query.includes(".");

  // 2. Match self and peers by FQDN or (when single-label) short MagicDNS label.
  const candidates: Array<{ name: string; hostName: string; addresses: readonly string[] }> = [
    netMap.self,
    ...netMap.peers,
  ];

  // Prefer exact FQDN match first.
  for (const node of candidates) {
    const nodeFqdn = normalizeName(node.name);
    if (nodeFqdn && query === nodeFqdn) {
      const ip = firstAddress(node.addresses, type);
      if (ip) return { ip, ttl: DEFAULT_TTL, type };
    }
    if (suffix && node.hostName) {
      const hostFqdn = `${normalizeName(node.hostName)}.${suffix}`;
      if (query === hostFqdn) {
        const ip = firstAddress(node.addresses, type);
        if (ip) return { ip, ttl: DEFAULT_TTL, type };
      }
    }
  }

  // Short-name lookup (e.g. "myserver") when MagicDNS is enabled (or suffix is present).
  if (isSingleLabel && (netMap.magicDNSEnabled || suffix !== "")) {
    for (const node of candidates) {
      const label = node.name ? shortLabelOf(node.name) : "";
      const host = normalizeName(node.hostName);
      if ((label && query === label) || (host && query === host)) {
        const ip = firstAddress(node.addresses, type);
        if (ip) return { ip, ttl: DEFAULT_TTL, type };
      }
    }
  }

  return null;
}

/** True when `name` ends with the tailnet's MagicDNS suffix (e.g. `.tail1234.ts.net`). */
export function isTailscaleMagicDnsName(name: string, netMap: TailscaleNetMap | null): boolean {
  if (!netMap || !netMap.magicDNSSuffix) return false;
  const query = normalizeName(name);
  const suffix = normalizeName(netMap.magicDNSSuffix);
  return !!suffix && (query === suffix || query.endsWith(`.${suffix}`));
}
