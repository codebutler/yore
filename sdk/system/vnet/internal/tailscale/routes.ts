// routes.ts — pure FIB route selection for the Tailscale TUN.
//
// Always routes Tailscale's CGNAT (100.64.0.0/10) and IPv6 ULA
// (fd7a:115c:a1e0::/48) ranges when the node has an address in that family.
// Also accepts peer-advertised subnet routes that do not overlap Yore's own
// networks and are not default routes (/0 — exit nodes are explicitly disabled).

import { inOwnNetworks, type OwnNetwork } from "../own-side.ts";
import { parseCidr, parseCidr6 } from "../config.ts";
import { TAILSCALE_CGNAT_CIDR, TAILSCALE_IPV6_CIDR, type TailscaleNetMap } from "./types.ts";

/**
 * Compute the list of CIDRs to install in lwIP's FIB via `tsTun`.
 * Excludes default routes (/0) and any prefix that collides with Yore's own networks.
 */
export function computeTailscaleRoutes(netMap: TailscaleNetMap | null, own: OwnNetwork): string[] {
  if (!netMap) return [];

  const routes: string[] = [];
  const seen = new Set<string>();
  const add = (cidr: string) => {
    if (!seen.has(cidr)) {
      seen.add(cidr);
      routes.push(cidr);
    }
  };

  const hasV4 = netMap.self.addresses.some((a) => !a.includes(":"));
  const hasV6 = netMap.self.addresses.some((a) => a.includes(":"));

  if (hasV4) add(TAILSCALE_CGNAT_CIDR);
  if (hasV6) add(TAILSCALE_IPV6_CIDR);

  for (const raw of netMap.subnetRoutes ?? []) {
    const trimmed = raw.trim();
    const slash = trimmed.indexOf("/");
    if (slash < 0) continue;
    const prefix = Number(trimmed.slice(slash + 1));
    // Never install a default route (no exit node support).
    if (!Number.isInteger(prefix) || prefix <= 0) continue;

    if (trimmed.includes(":")) {
      if (!hasV6 || prefix > 128) continue;
      try {
        const parsed = parseCidr6(trimmed);
        if (inOwnNetworks(parsed.networkText, own)) continue;
        add(`${parsed.networkText}/${String(parsed.prefix)}`);
      } catch {
        continue;
      }
    } else {
      if (!hasV4 || prefix > 32) continue;
      try {
        const parsed = parseCidr(trimmed);
        // Reject prefixes covering the gateway LAN or loopback/unspecified.
        if (inOwnNetworks(parsed.network, own) || inOwnNetworks(parsed.ip, own)) continue;
        // Also reject broad prefixes that would swallow our LAN (e.g. 10.0.0.0/8).
        const lan = parseCidr(own.gatewayCidr);
        if (prefix <= lan.prefix && cidrContainsIpv4(parsed.network, prefix, lan.ip)) continue;
        add(`${parsed.network}/${String(parsed.prefix)}`);
      } catch {
        continue;
      }
    }
  }

  return routes;
}

function ipv4ToU32(ip: string): number {
  const parts = ip.split(".").map(Number);
  return (
    (((parts[0] ?? 0) << 24) |
      ((parts[1] ?? 0) << 16) |
      ((parts[2] ?? 0) << 8) |
      (parts[3] ?? 0)) >>>
    0
  );
}

function cidrContainsIpv4(network: string, prefix: number, address: string): boolean {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipv4ToU32(network) & mask) === (ipv4ToU32(address) & mask);
}
