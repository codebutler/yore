// config.js — pure config + validation for the virtual network (sdk/system/vnet/internal).
// No DOM / IndexedDB at module load: safe under `bun test`.

import { parseIpv6Text, formatIp } from "./wan/codecs.ts";
import { hostLanAddress, IDENTITY_YORE } from "./yore6-addr.ts";

/** Sentinel: derive the IPv6 gateway/prefix from this Yore computer's identity key. */
export const GATEWAY_CIDR6_AUTO = "auto";

/** The pre-keyed shared LAN ULA — the old default, now the no-identity fallback. */
export const LEGACY_GATEWAY_CIDR6 = "fdcb:0:0:2::1/64";

export const DEFAULT_CONFIG = {
  gatewayCidr: "10.0.2.1/24",
  /** LAN bridge ULA + prefix length (guests SLAAC under this /64 via RAs).
   *  "auto" derives the keyed /64 from the net-fs identity at enable time
   *  (resolveGatewayCidr6); an explicit CIDR is a manual override. */
  gatewayCidr6: GATEWAY_CIDR6_AUTO,
  /** Serve DHCPv4 on the LAN (option 3/6/54 → this gateway). */
  dhcpServerEnabled: true,
  /** Emit ICMPv6 Router Advertisements so guests SLAAC + install a default route. */
  routerAdvertisementsEnabled: true,
  dhcpStart: "10.0.2.100",
  dhcpEnd: "10.0.2.200",
  dnsServers: ["10.0.2.1"],
  dnsRecords: [{ name: "gateway.internal", ip: "10.0.2.1" }],
};

/** Storage is an untyped boundary. Merge old partial records before checking
 * their shape; malformed storage falls back exactly like invalid JSON. CIDR
 * policy remains validateConfig's responsibility, not this decoder's. */
export function storedConfig(raw: string | null): typeof DEFAULT_CONFIG {
  try {
    const value: unknown = raw ? JSON.parse(raw) : {};
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return { ...DEFAULT_CONFIG };
    }
    const cfg: Record<string, unknown> = { ...DEFAULT_CONFIG, ...value };
    const strings = (v: unknown): v is string[] =>
      Array.isArray(v) && v.every((s: unknown) => typeof s === "string");
    const records = (v: unknown): v is { name: string; ip: string }[] =>
      Array.isArray(v) &&
      v.every(
        (r: unknown) =>
          typeof r === "object" &&
          r !== null &&
          "name" in r &&
          typeof r.name === "string" &&
          "ip" in r &&
          typeof r.ip === "string",
      );
    if (
      typeof cfg.gatewayCidr !== "string" ||
      typeof cfg.dhcpStart !== "string" ||
      typeof cfg.dhcpEnd !== "string" ||
      typeof cfg.dhcpServerEnabled !== "boolean" ||
      typeof cfg.routerAdvertisementsEnabled !== "boolean" ||
      !strings(cfg.dnsServers) ||
      !records(cfg.dnsRecords)
    )
      return { ...DEFAULT_CONFIG };
    return {
      ...cfg,
      gatewayCidr: cfg.gatewayCidr,
      gatewayCidr6: migrateGatewayCidr6(cfg.gatewayCidr6),
      dhcpStart: cfg.dhcpStart,
      dhcpEnd: cfg.dhcpEnd,
      dhcpServerEnabled: cfg.dhcpServerEnabled,
      routerAdvertisementsEnabled: cfg.routerAdvertisementsEnabled,
      dnsServers: cfg.dnsServers,
      dnsRecords: cfg.dnsRecords,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

// Preserve JS callers' text coercion without claiming storage is typed.
function configText(value: unknown): string {
  return String(value);
}

const toLong = (ip: string) => {
  const p = ip.split(".");
  if (p.length !== 4) throw new Error(`bad ip: ${ip}`);
  return (
    p.reduce((acc: number, o) => {
      const n = Number(o);
      if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error(`bad ip: ${ip}`);
      return (acc << 8) + n;
    }, 0) >>> 0
  );
};
const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 0xff).join(".");

export function parseCidr(cidr: string) {
  const [ip, prefixStr] = configText(cidr).split("/");
  if (ip === undefined || prefixStr === undefined) throw new Error(`bad cidr: ${configText(cidr)}`);
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) throw new Error(`bad cidr: ${cidr}`);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const ipL = toLong(ip);
  return {
    ip,
    prefix,
    netmask: toIp(mask),
    network: toIp((ipL & mask) >>> 0),
    broadcast: toIp(((ipL & mask) | (~mask >>> 0)) >>> 0),
  };
}

/**
 * Parse an IPv6 CIDR (`addr/prefix`). Returns the compressed address, prefix
 * length, and the /prefix network address (host bits cleared) as 16 bytes + text.
 */
export function parseCidr6(cidr: string) {
  const raw = configText(cidr).trim();
  const slash = raw.lastIndexOf("/");
  if (slash < 0) throw new Error(`bad ipv6 cidr: ${cidr}`);
  const ip = raw.slice(0, slash);
  const prefix = Number(raw.slice(slash + 1));
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) {
    throw new Error(`bad ipv6 cidr: ${cidr}`);
  }
  const addr = parseIpv6Text(ip);
  const network = new Uint8Array(16);
  const fullBytes = Math.floor(prefix / 8);
  const rem = prefix % 8;
  network.set(addr.subarray(0, fullBytes));
  if (rem) {
    const partial = addr[fullBytes];
    if (partial === undefined) throw new Error("IPv6 address is incomplete");
    network[fullBytes] = partial & (0xff << (8 - rem));
  }
  return {
    ip: formatIp(addr),
    prefix,
    network,
    networkText: formatIp(network),
    addr,
  };
}

/**
 * Resolve the config's gatewayCidr6 to a concrete `addr/64` text.
 * "auto" + a pubkey → this key's derived LAN gateway (`<keyed-prefix>::1/64`);
 * "auto" + null (identity not loaded / unavailable) → the legacy shared ULA;
 * an explicit CIDR passes through untouched. Pure — callers supply the pubkey.
 */
export function resolveGatewayCidr6(
  cfg: Pick<VnetConfig, "gatewayCidr6">,
  identityPubkey: string | null,
): string {
  const raw = configText(cfg.gatewayCidr6 || GATEWAY_CIDR6_AUTO).trim();
  if (raw !== GATEWAY_CIDR6_AUTO) return raw;
  if (!identityPubkey) return LEGACY_GATEWAY_CIDR6;
  try {
    return `${hostLanAddress(IDENTITY_YORE, identityPubkey)}/64`;
  } catch {
    return LEGACY_GATEWAY_CIDR6;
  }
}

/**
 * Migration for configs stored before "auto" existed: a stored gatewayCidr6
 * equal to the old default (the legacy shared ULA) is treated as "auto" —
 * the user never chose it, it was just the default. An explicit different
 * CIDR is a real override and passes through. Applied where the config is
 * read from localStorage (sdk/system/vnet.ts loadConfig), keeping this pure.
 */
export function migrateGatewayCidr6(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || raw === LEGACY_GATEWAY_CIDR6) return GATEWAY_CIDR6_AUTO;
  return raw;
}

export type VnetConfig = {
  gatewayCidr: string;
  gatewayCidr6: string;
  dhcpServerEnabled: boolean;
  routerAdvertisementsEnabled: boolean;
  dhcpStart: string;
  dhcpEnd: string;
  dnsServers: string[];
  dnsRecords?: { name: string; ip: string }[];
};

export function validateConfig(cfg: VnetConfig) {
  try {
    const { ip: gw, network, broadcast, netmask } = parseCidr(cfg.gatewayCidr);
    const maskL = toLong(netmask),
      netL = toLong(network);
    const inSubnet = (ip: string) => (toLong(ip) & maskL) >>> 0 === netL;
    const usable = (ip: string) => inSubnet(ip) && ip !== network && ip !== broadcast;
    if (!usable(gw)) return { ok: false, error: "gateway is not a usable host in its subnet" };
    if (!usable(cfg.dhcpStart)) return { ok: false, error: "DHCP start is outside the subnet" };
    if (!usable(cfg.dhcpEnd)) return { ok: false, error: "DHCP end is outside the subnet" };
    const s = toLong(cfg.dhcpStart),
      e = toLong(cfg.dhcpEnd),
      g = toLong(gw);
    if (s > e) return { ok: false, error: "DHCP start is after end" };
    if (g >= s && g <= e) return { ok: false, error: "DHCP range must not include the gateway" };
    for (const d of cfg.dnsServers) toLong(d);
    for (const r of cfg.dnsRecords || []) toLong(r.ip);

    // "auto" derives a /64 from the identity key at enable time — nothing to
    // parse here; only an explicit CIDR is validated.
    const raw6 = configText(cfg.gatewayCidr6 || GATEWAY_CIDR6_AUTO).trim();
    if (raw6 !== GATEWAY_CIDR6_AUTO) {
      const v6 = parseCidr6(raw6);
      // Guests SLAAC on a /64; anything else is almost certainly a misconfig.
      if (v6.prefix !== 64) {
        return { ok: false, error: "IPv6 prefix length must be 64 (SLAAC)" };
      }
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * DHCP serve options. `router` (option 3, the guest's default gateway) defaults
 * to the lwIP gateway (10.0.2.1) — the guest sends off-LAN traffic there and
 * lwIP forwards it out the wan0 TUN (pc#714). The override exists because
 * `@tcpip/dhcp` writes option 3 from `router` and option 54 from
 * `serverIdentifier` independently, so a caller CAN advertise a default route
 * distinct from the DHCP server identity + DNS; the wan path no longer needs to.
 * @param {{ router?: string }} [opts] override the advertised default gateway
 */
export function dhcpServeOptions(cfg: VnetConfig, opts: { router?: string } = {}) {
  const { ip: gw, netmask } = parseCidr(cfg.gatewayCidr);
  return {
    leaseRange: { start: cfg.dhcpStart, end: cfg.dhcpEnd },
    serverIdentifier: gw,
    netmask,
    router: opts.router ?? gw,
    dnsServers: cfg.dnsServers,
  };
}

/** Convert a dotted-quad subnet mask to a prefix length. */
export function maskToPrefix(dottedMask: string) {
  const parts = dottedMask.split(".").map(Number);
  let bits = 0;
  for (const p of parts) {
    let b = p;
    while (b & 0x80) {
      bits++;
      b = (b << 1) & 0xff;
    }
  }
  return bits;
}

/**
 * Parse the DHCP DNS-records textarea (one `name=ip` per line) into records.
 * @param {string} text
 * @returns {{ name: string, ip: string }[]}
 */
export function parseDnsRecords(text: string): { name: string; ip: string }[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const eqIdx = line.indexOf("=");
      if (eqIdx === -1) return null;
      return { name: line.slice(0, eqIdx).trim(), ip: line.slice(eqIdx + 1).trim() };
    })
    .filter((r) => r !== null);
}
