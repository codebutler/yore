// settings-network store — pure, DOM-free marshaling between the panel's
// plain form-field strings and a VnetConfig, plus the validate/save and
// enable/disable orchestration. No widget or toolkit imports: the view passes
// plain strings in and reads plain strings out, so this stays reviewable
// without knowing a widget exists and headless-testable (store.test.ts).

import { getConfig, setConfig, enable, disable, isEnabled, getStatus } from "../../vnet/index.ts";
import {
  validateConfig,
  parseCidr,
  parseCidr6,
  maskToPrefix,
  parseDnsRecords,
  GATEWAY_CIDR6_AUTO,
} from "../../vnet/config.ts";
import type { VnetConfig } from "../../vnet/config.ts";
import { formatProxyNodeUrl } from "../../vnet/proxy/dns.ts";
import { loadWanPrefs, saveWanPrefs, type WanPrefs } from "../../vnet/wan/config.ts";
import {
  CUSTOM_PROVIDER_ID,
  WAN_PROVIDERS,
  getProvider,
  udpCapability,
  validateWispUrl,
  type WanProvider,
} from "../../vnet/wan/providers.ts";

export interface DnsRecord {
  name: string;
  ip: string;
}

/** The panel's raw text fields, decoupled from any widget. */
export interface NetFormFields {
  ip: string;
  mask: string;
  ip6: string;
  prefix6: string;
  preferredDns: string;
  alternateDns: string;
  dhcpStart: string;
  dhcpEnd: string;
  dnsRecordsText: string;
  dhcpServerEnabled: boolean;
  routerAdvertisementsEnabled: boolean;
}

/** Assemble a VnetConfig from raw form-field strings. */
export function fieldsToConfig(f: NetFormFields): VnetConfig {
  const prefix = maskToPrefix(f.mask);
  const p6 = Number(String(f.prefix6).trim()) || 64;
  // The TCP/IP panel's IPv6 boxes are live read-outs of the identity-derived
  // LAN address; they always submit "auto". An explicit literal is still
  // accepted here as a manual override (tests / older saved configs).
  const ip6 = f.ip6.trim().toLowerCase();
  return {
    gatewayCidr: `${f.ip}/${prefix}`,
    gatewayCidr6: !ip6 || ip6 === GATEWAY_CIDR6_AUTO ? GATEWAY_CIDR6_AUTO : `${f.ip6.trim()}/${p6}`,
    dhcpServerEnabled: !!f.dhcpServerEnabled,
    routerAdvertisementsEnabled: !!f.routerAdvertisementsEnabled,
    dhcpStart: f.dhcpStart,
    dhcpEnd: f.dhcpEnd,
    dnsServers: [f.preferredDns, f.alternateDns]
      .map((s) => s.trim())
      .filter((s) => s && s !== "0.0.0.0"),
    dnsRecords: parseDnsRecords(f.dnsRecordsText) as DnsRecord[],
  };
}

/** Decompose a stored VnetConfig back into display-ready form-field strings.
 *  A malformed gatewayCidr falls back to the "0.0.0.0" defaults. */
export function configToFields(cfg: VnetConfig): NetFormFields {
  let ip = "0.0.0.0";
  let mask = "0.0.0.0";
  try {
    const parsed = parseCidr(cfg.gatewayCidr) as { ip: string; netmask: string };
    ip = parsed.ip;
    mask = parsed.netmask;
  } catch {
    // leave defaults
  }
  let ip6 = GATEWAY_CIDR6_AUTO;
  let prefix6 = "64";
  if (cfg.gatewayCidr6 && cfg.gatewayCidr6 !== GATEWAY_CIDR6_AUTO) {
    try {
      const v6 = parseCidr6(cfg.gatewayCidr6);
      ip6 = v6.ip;
      prefix6 = String(v6.prefix);
    } catch {
      // leave "auto"
    }
  }
  const dns = cfg.dnsServers || [];
  return {
    ip,
    mask,
    ip6,
    prefix6,
    preferredDns: dns[0] || "0.0.0.0",
    alternateDns: dns[1] || "",
    dhcpStart: cfg.dhcpStart || "0.0.0.0",
    dhcpEnd: cfg.dhcpEnd || "0.0.0.0",
    dnsRecordsText: (cfg.dnsRecords || []).map((r) => `${r.name}=${r.ip}`).join("\n"),
    dhcpServerEnabled: cfg.dhcpServerEnabled !== false,
    routerAdvertisementsEnabled: cfg.routerAdvertisementsEnabled !== false,
  };
}

/** Load the persisted config as display-ready form fields. */
export function loadFields(): NetFormFields {
  return configToFields(getConfig() as VnetConfig);
}

/** Validate + persist a form. Returns the validation/persist error string on
 *  failure, or null on success. */
export async function saveFields(f: NetFormFields): Promise<string | null> {
  const cfg = fieldsToConfig(f);
  const v = validateConfig(cfg) as { ok: boolean; error?: string };
  if (!v.ok) return v.error || "Invalid configuration.";
  try {
    await setConfig(cfg);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Toggle the virtual network on/off; returns an error string on failure,
 *  else null. The caller rolls back its checkbox on a non-null result. */
export async function setEnabled(next: boolean): Promise<string | null> {
  try {
    if (next) await enable();
    else await disable();
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// ── Internet uplink (wan0 / Wisp bridge) ──────────────────────────────────

// The provider registry (demos + Puter) + resolve() live in js/vnet/wan/
// providers.ts; the panel selects a provider by id and the endpoint is resolved
// at enable() time. Re-exported so the view has one import surface.
export { CUSTOM_PROVIDER_ID, WAN_PROVIDERS, getProvider, udpCapability, type WanProvider };
export type { WanPrefs };

export function loadWan(): WanPrefs {
  return loadWanPrefs();
}

/** Persist the uplink prefs; re-cycle the stack (if up) so enable() re-resolves
 *  the provider and rebuilds the wan tap with the new config. Returns an error
 *  string or null. A custom relay's URL is vetted here rather than at cycle
 *  time so a typo reads as "that isn't a URL", not "the uplink failed". */
export async function saveWan(prefs: WanPrefs): Promise<string | null> {
  if (prefs.enabled && prefs.provider === CUSTOM_PROVIDER_ID) {
    const checked = validateWispUrl(prefs.custom?.url ?? "");
    if (!checked.ok) {
      saveWanPrefs(prefs); // keep what they typed; just don't cycle on it
      return checked.error;
    }
  }
  saveWanPrefs(prefs);
  if (isEnabled()) {
    try {
      await disable({ persist: false });
      await enable({ persist: false });
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }
  return null;
}

export { isEnabled, getStatus };

// ── the service list ────────────────────────────────────────────────────────
//
// "Host services" and "the YoreNet proxy" are the same listeners reached two
// ways, not two kinds of thing: an app like net-web or buzz registers a
// gateway listener (js/vnet/services.ts — addressed by LOCATION, the router's
// IPv4/ULA) AND declares a `proxy:` manifest (js/vnet/proxy/ — addressed by
// IDENTITY, a keyed yore6 /128 + its DNS zone), both landing in the same
// handleConnection. So the panel shows ONE row per service carrying both
// addresses, built here. Services with no `proxy:` manifest (9P, /Ctl) simply
// have no keyed address; that absence is the real distinction.

/** One merged row: a listener plus the keyed address it also answers on. */
export interface ServiceRow {
  /** Stable row identity (the gateway port — one service per port). */
  id: number;
  label: string;
  port: number;
  /** `<gateway>:<port>` — always present. */
  gateway: string;
  /** Keyed yore6 address for this machine, or "" when the app declares none. */
  yore: string;
  listening: boolean;
}

/** yore6 binding rows as `getStatus().yore6.bindings` yields them. */
export interface ServiceBinding {
  identity: string;
  port: number;
  protocol: string;
  dnsZone?: string;
}

/** Gateway listeners as `getStatus().services` yields them. */
export interface ServiceListener {
  protocol?: "tcp" | "udp";
  port: number;
  label: string;
  listening: boolean;
}

// Protocols whose keyed address reads as a URL rather than a bare host:port.
// Keyed off the binding's declared `protocol` — never off which app owns it.
const URL_SCHEMES: Record<string, string> = { http: "http", irc: "irc" };

/**
 * The keyed guest-facing address for one yore6 binding, or "" when it can't
 * be formed (no DNS zone, or no local key in that identity family yet).
 * `keys` maps an identity family ("net-fs", "buzz") to this machine's pubkey
 * hex for it — the caller resolves those, so this stays pure.
 */
export function yoreAddressFor(
  b: ServiceBinding,
  keys: Record<string, string>,
  hostname: string,
): string {
  const key = keys[b.identity];
  if (!b.dnsZone || !key) return "";
  const url = formatProxyNodeUrl({ hostname, pubkey: key, zone: b.dnsZone });
  if (b.protocol === "http") return url;
  const host = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const scheme = URL_SCHEMES[b.protocol];
  return scheme ? `${scheme}://${host}:${b.port}` : `${host}:${b.port}`;
}

/** Merge gateway listeners + yore6 bindings into one row per service. */
export function buildServiceRows(input: {
  gateway: string;
  services: ServiceListener[];
  bindings: ServiceBinding[];
  keys: Record<string, string>;
  hostname: string;
}): ServiceRow[] {
  const byPort = new Map<number, ServiceBinding>();
  for (const b of input.bindings) byPort.set(b.port, b);
  return input.services.map((svc) => {
    const b = svc.protocol === "udp" ? undefined : byPort.get(svc.port);
    return {
      id: svc.port,
      label: svc.label,
      port: svc.port,
      gateway: `${input.gateway}:${svc.port}`,
      yore: b ? yoreAddressFor(b, input.keys, input.hostname) : "",
      listening: svc.listening,
    };
  });
}
