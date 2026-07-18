// config.js — pure config + validation for the virtual network (js/vnet).
// No DOM / IndexedDB at module load: safe under `bun test`.

export const DEFAULT_CONFIG = {
  gatewayCidr: "10.0.2.1/24",
  dhcpStart: "10.0.2.100",
  dhcpEnd: "10.0.2.200",
  dnsServers: ["10.0.2.1"],
  dnsRecords: [{ name: "gateway.cb", ip: "10.0.2.1" }],
};

const toLong = (ip: string) => {
  const p = ip.split(".");
  if (p.length !== 4) throw new Error(`bad ip: ${ip}`);
  return (
    p.reduce((acc: number, o: string) => {
      const n = Number(o);
      if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error(`bad ip: ${ip}`);
      return (acc << 8) + n;
    }, 0) >>> 0
  );
};
const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 0xff).join(".");

export function parseCidr(cidr: string) {
  const [ip, prefixStr] = String(cidr).split("/");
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

export type VnetConfig = {
  gatewayCidr: string;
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
    for (const d of cfg.dnsServers || []) toLong(d);
    for (const r of cfg.dnsRecords || []) toLong(r.ip);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * DHCP serve options. The `router` (option 3, the guest's default gateway) can
 * be advertised separately from the DHCP server identity + DNS, which stay at
 * the lwIP gateway: when the wan uplink is up we point the default route at
 * wan0 (10.0.2.2) so off-LAN traffic reaches the slirp, while DNS/9P/services
 * stay at 10.0.2.1. `@tcpip/dhcp` writes option 3 from `router` and option 54
 * from `serverIdentifier` independently, so this is a plain field override.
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
