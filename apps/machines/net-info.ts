// net-info.ts — pure helpers behind the manager's per-VM "Network" section
// (keyed-host-address plan, L9 surfacing). DOM-free, headless-importable
// (bun-tested leaf): URL formatting + learned-address picking only; the live
// wiring (getPortAddrs polling, reach-policy reads/writes) lives in index.ts.

import { formatProxyNodeUrl, sanitizeDnsLabel } from "../../sdk/system/vnet/internal/proxy/dns.ts";
import type { AddrLearnEntry } from "../../sdk/system/vnet/internal/addr-learn.ts";

/** Everything the view renders for one running VM's Network section. */
export interface VmNetInfo {
  /** The guest NIC's MAC — the reach-policy key (learned when possible). */
  mac: string;
  /** Best learned guest IPv6 (non-link-local preferred), null while learning. */
  ip6: string | null;
  /** Learned guest IPv4 (DHCP lease), shown while/if no IPv6 appears. */
  ip4: string | null;
  /** `http://<vmlabel>.<host>-<key>.<zone>/`, null when unavailable. */
  url: string | null;
  /** Reach policy (sdk/system/vnet/internal/reach-policy.ts) — default off. */
  reachable: boolean;
  /** Display form of the port allowlist ("" = all ports while reachable). */
  portsText: string;
}

/**
 * Guest-facing URL for a VM's DNS label: the host node URL
 * (formatProxyNodeUrl) with the VM's sanitized label as an extra subdomain on
 * the left — `http://<vmlabel>.<host>-<key32>.<key32>.<zone>/`. Null when the name
 * sanitizes to nothing or the key/zone is unusable.
 */
export function vmGuestUrl(
  vmName: string,
  hostname: string,
  pubkey: string,
  zone: string,
): string | null {
  const label = sanitizeDnsLabel(vmName);
  if (!label) return null;
  try {
    const base = formatProxyNodeUrl({ hostname, pubkey, zone });
    return `http://${label}.${base.slice("http://".length)}`;
  } catch {
    return null;
  }
}

/**
 * Pick the guest address to display from a port's learned entries: the first
 * non-link-local IPv6 anywhere on the port, else a link-local fallback.
 * Also reports WHOSE mac that pick belongs to (the learner's frame-source
 * MAC — the true per-VM identity even when it differs from the tap port's).
 */
export function pickGuestIp6(entries: AddrLearnEntry[] | null): {
  ip6: string | null;
  ip4: string | null;
  mac: string | null;
} {
  if (!entries) return { ip6: null, ip4: null, mac: null };
  const ip4 = entries.find((e) => e.ip4.length)?.ip4[0] ?? null;
  let linkLocal: { ip6: string; mac: string } | null = null;
  for (const e of entries) {
    const ip6 = e.ip6[0];
    if (ip6) return { ip6, ip4, mac: e.mac };
    const localIp6 = e.ip6LinkLocal[0];
    if (!linkLocal && localIp6) linkLocal = { ip6: localIp6, mac: e.mac };
  }
  if (linkLocal) return { ...linkLocal, ip4 };
  return { ip6: null, ip4, mac: entries[0]?.mac ?? null };
}
