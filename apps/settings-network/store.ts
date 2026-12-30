// settings-network store — pure, DOM-free marshaling between the panel's
// plain form-field strings and a VnetConfig, plus the validate/save and
// enable/disable orchestration. No widget or toolkit imports: the view passes
// plain strings in and reads plain strings out, so this stays reviewable
// without knowing a widget exists and headless-testable (store.test.ts).

import {
  getConfig,
  setConfig,
  enable,
  disable,
  isEnabled,
  getStatus,
  applyWanPrefs,
  connectTailscale,
  loginTailscaleWithAuthKey,
  disconnectTailscale,
  logoutTailscale,
  getTailscaleStatus,
} from "../../sdk/system/vnet.ts";
import {
  defaultTailscaleStatus,
  loadTailscalePrefs,
  normalizeTailscaleHostname,
  type TailscaleConnectOptions,
  type TailscalePeer,
  type TailscalePrefs,
  type TailscaleStatus,
} from "../../sdk/system/vnet/tailscale.ts";
import {
  validateConfig,
  parseCidr,
  parseCidr6,
  maskToPrefix,
  parseDnsRecords,
  GATEWAY_CIDR6_AUTO,
} from "../../sdk/system/vnet/config.ts";
import type { VnetConfig } from "../../sdk/system/vnet/config.ts";
import { formatProxyNodeUrl } from "../../sdk/system/vnet/proxy.ts";
import { loadWanPrefs, type WanPrefs } from "../../sdk/system/vnet/wan/config.ts";
import {
  CUSTOM_PROVIDER_ID,
  WAN_PROVIDERS,
  getProvider,
  udpCapability,
  type WanProvider,
} from "../../sdk/system/vnet/wan/providers.ts";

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

// These three inputs already normalize legacy values; keep that boundary
// separate from the panel's fully typed text/checkbox state.
type NetFormInput = Omit<
  NetFormFields,
  "prefix6" | "dhcpServerEnabled" | "routerAdvertisementsEnabled"
> & {
  prefix6: unknown;
  dhcpServerEnabled: unknown;
  routerAdvertisementsEnabled: unknown;
};

/** Assemble a VnetConfig from raw form fields, retaining legacy normalization. */
export function fieldsToConfig(f: NetFormInput): VnetConfig {
  const prefix = maskToPrefix(f.mask);
  const p6 = Number(String(f.prefix6).trim()) || 64;
  // The TCP/IP panel's IPv6 boxes are live read-outs of the identity-derived
  // LAN address; they always submit "auto". An explicit literal is still
  // accepted here as a manual override (tests / older saved configs).
  const ip6 = f.ip6.trim().toLowerCase();
  return {
    gatewayCidr: `${f.ip}/${String(prefix)}`,
    gatewayCidr6:
      !ip6 || ip6 === GATEWAY_CIDR6_AUTO ? GATEWAY_CIDR6_AUTO : `${f.ip6.trim()}/${String(p6)}`,
    dhcpServerEnabled: !!f.dhcpServerEnabled,
    routerAdvertisementsEnabled: !!f.routerAdvertisementsEnabled,
    dhcpStart: f.dhcpStart,
    dhcpEnd: f.dhcpEnd,
    dnsServers: [f.preferredDns, f.alternateDns]
      .map((s) => s.trim())
      .filter((s) => s && s !== "0.0.0.0"),
    dnsRecords: parseDnsRecords(f.dnsRecordsText),
  };
}

/** Decompose a stored VnetConfig back into display-ready form-field strings.
 *  A malformed gatewayCidr falls back to the "0.0.0.0" defaults. */
export function configToFields(
  cfg: Partial<VnetConfig> & Pick<VnetConfig, "gatewayCidr">,
): NetFormFields {
  let ip = "0.0.0.0";
  let mask = "0.0.0.0";
  try {
    const parsed = parseCidr(cfg.gatewayCidr);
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
  return configToFields(getConfig());
}

/** Validate + persist a form. Returns the validation/persist error string on
 *  failure, or null on success. */
export async function saveFields(f: NetFormFields): Promise<string | null> {
  const cfg = fieldsToConfig(f);
  const v = validateConfig(cfg);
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

// The provider registry (demos + Puter) + resolve() live in sdk/system/vnet/internal/wan/
// providers.ts; the panel selects a provider by id and the endpoint is resolved
// at enable() time. Re-exported so the view has one import surface.
export { CUSTOM_PROVIDER_ID, WAN_PROVIDERS, getProvider, udpCapability, type WanProvider };
export type { WanPrefs };

export function loadWan(): WanPrefs {
  return loadWanPrefs();
}

/** Persist the uplink prefs and re-cycle the stack if it is up (vnet's
 *  applyWanPrefs). Returns an error string or null. */
export async function saveWan(prefs: WanPrefs): Promise<string | null> {
  return applyWanPrefs(prefs);
}

export {
  isEnabled,
  getStatus,
  connectTailscale,
  loginTailscaleWithAuthKey,
  disconnectTailscale,
  logoutTailscale,
  getTailscaleStatus,
  defaultTailscaleStatus,
  normalizeTailscaleHostname,
  type TailscaleConnectOptions,
  type TailscalePeer,
  type TailscalePrefs,
  type TailscaleStatus,
};

export function loadTailscale(): TailscalePrefs {
  return loadTailscalePrefs();
}

export interface TailscaleSummary {
  readonly text: string;
  readonly tone: "ok" | "warn" | "busy" | "off";
}

/** Plain-English status line + indicator tone for the Tailscale tab. */
export function tailscaleStatusSummary(
  ts: TailscaleStatus | null | undefined,
  vnetEnabled: boolean,
): TailscaleSummary {
  if (!vnetEnabled) return { text: "The virtual network is off.", tone: "off" };
  if (!ts || ts.phase === "off") return { text: "Off", tone: "off" };
  if (ts.phase === "error")
    return { text: ts.error || "Could not connect to Tailscale.", tone: "warn" };
  if (ts.phase === "loading" || ts.phase === "starting") {
    return { text: "Connecting to Tailscale…", tone: "busy" };
  }
  if (ts.phase === "needs-login") {
    return {
      text: ts.authUrl ? "Sign in to finish connecting." : "Waiting for sign-in link…",
      tone: "busy",
    };
  }
  if (ts.phase === "running") {
    const net = ts.tailnetName ? ` to ${ts.tailnetName}` : "";
    const count = ts.peers.length;
    const suffix = count === 1 ? "1 device" : `${String(count)} devices`;
    return { text: `Connected${net} — ${suffix}.`, tone: "ok" };
  }
  return { text: "Disconnected", tone: "off" };
}

export interface TailscalePeerRow {
  readonly id: string;
  readonly name: string;
  readonly ip: string;
  readonly os: string;
  readonly online: boolean;
}

/** Sort tailnet peers with online devices first, then by short name. */
export function buildTailscalePeerRows(peers: readonly TailscalePeer[]): TailscalePeerRow[] {
  return [...peers]
    .map((peer) => {
      const shortName = peer.hostName || peer.name.split(".")[0] || peer.id;
      const ipv4 = peer.addresses.find((a) => !a.includes(":"));
      const ipv6 = peer.addresses.find((a) => a.includes(":"));
      return {
        id: peer.id,
        name: shortName,
        ip: ipv4 ?? ipv6 ?? "—",
        os: peer.os || "—",
        online: peer.online,
      };
    })
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

// ── the service list ────────────────────────────────────────────────────────
//
// The Services tab is the TCP/IP view of listeners on this machine. Each row
// carries the IPv4 and IPv6 socket addresses for the same listener.

/** One service listener and its addresses on both IP families. */
export interface ServiceRow {
  /** Stable row identity (the gateway port — one service per port). */
  id: number;
  label: string;
  port: number;
  /** `<gateway>:<port>` — always present. */
  ipv4: string;
  /** Bracketed IPv6 gateway and port, or "" while IPv6 is unavailable. */
  ipv6: string;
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
const URL_SCHEMES: Record<string, string> = { http: "http", https: "https", irc: "irc" };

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
  if (b.protocol === "https") return url.replace(/^http:\/\//, "https://");
  const host = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const scheme = URL_SCHEMES[b.protocol];
  return scheme ? `${scheme}://${host}:${String(b.port)}` : `${host}:${String(b.port)}`;
}

/** Build one dual-stack display row per listener. */
export function buildServiceRows(input: {
  gateway: string;
  gateway6?: string | null;
  services: ServiceListener[];
}): ServiceRow[] {
  return input.services.map((svc) => ({
    id: svc.port,
    label: svc.label,
    port: svc.port,
    ipv4: `${input.gateway}:${String(svc.port)}`,
    ipv6: input.gateway6 ? `[${input.gateway6}]:${String(svc.port)}` : "",
    listening: svc.listening,
  }));
}
