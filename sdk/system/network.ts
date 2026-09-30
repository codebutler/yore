// The virtual network's settings, as a program reads and changes them: on or
// off, its TCP/IP configuration (gateway, DHCP, DNS), and the Internet
// uplink. The stack itself — ports, host sockets, the emulators' wires — is
// sdk/system/vnet.ts; this is only what Settings ▸ Network shows, and Wren's
// Network is generated from this file.

/**
 * The desktop's virtual network: its TCP/IP settings and whether it reaches the Internet.
 *
 * Yore runs a small network inside the desktop that guest machines, Wine and
 * programs' sockets share: a gateway, DHCP, DNS, and optionally an uplink
 * to the Internet through a relay. Changing any of it can cut a guest off or
 * put this desktop on the Internet, so a program is asked once whether it
 * may; reading is free.
 *
 * @example
 * ```wren
 * import "system/network" for Network
 * var cfg = Network.config()
 * System.print(cfg.gatewayCidr) //> 10.0.2.1/24
 * System.print(Network.checkConfig({"dhcpStart": "10.0.2.1"})) //> DHCP range must not include the gateway
 * ```
 *
 * @wren-service
 */

import type { Program } from "./program/internal/program.ts";
import { checkProgramMay } from "./scripting/internal/permissions.ts";
import {
  applyWanPrefs,
  disable,
  enable,
  getConfig,
  isEnabled,
  setConfig as saveConfig,
} from "./vnet.ts";
import { validateConfig, type VnetConfig } from "./vnet/internal/config.ts";
import { loadWanPrefs } from "./vnet/wan/config.ts";
import { WAN_PROVIDERS } from "./vnet/internal/wan/providers.ts";

/** A name the network's DNS answers with a fixed address. */
export interface DnsRecord {
  /** The name. */
  readonly name: string;
  /** Its IPv4 address. */
  readonly ip: string;
}

/** The network's TCP/IP settings. */
export interface NetworkConfig {
  /** The gateway's address and subnet, as CIDR ("10.0.2.1/24"). */
  readonly gatewayCidr: string;
  /** The IPv6 gateway's CIDR, or "auto" (derived from this desktop's key). */
  readonly gatewayCidr6: string;
  /** Whether the gateway hands out IPv4 addresses (DHCP). */
  readonly dhcpServerEnabled: boolean;
  /** Whether the gateway announces the IPv6 prefix (router advertisements). */
  readonly routerAdvertisementsEnabled: boolean;
  /** The first address DHCP hands out. */
  readonly dhcpStart: string;
  /** The last address DHCP hands out. */
  readonly dhcpEnd: string;
  /** The DNS servers DHCP tells guests to use. */
  readonly dnsServers: readonly string[];
  /** Names the network's DNS answers itself. */
  readonly dnsRecords: readonly DnsRecord[];
}

/** Changes to the TCP/IP settings: what is left out stays as it is. */
export interface NetworkConfigChanges {
  readonly gatewayCidr?: string;
  readonly gatewayCidr6?: string;
  readonly dhcpServerEnabled?: boolean;
  readonly routerAdvertisementsEnabled?: boolean;
  readonly dhcpStart?: string;
  readonly dhcpEnd?: string;
  readonly dnsServers?: readonly string[];
  readonly dnsRecords?: readonly DnsRecord[];
}

/** Whether the network reaches the Internet, and through which relay. */
export interface InternetSettings {
  /** Whether the uplink is on. */
  readonly enabled: boolean;
  /** The relay's id (one of `internetProviders()`). */
  readonly provider: string;
}

/** A relay the network can reach the Internet through. */
export interface InternetProvider {
  /** Its id. */
  readonly id: string;
  /** Its name. */
  readonly label: string;
  /** Whether it carries UDP: "yes", "no" or "unknown" (without it, QUIC/UDP guest apps fail). */
  readonly udp: string;
  /** Whether it needs a sign-in token (set one in Settings ▸ Network). */
  readonly requiresAuth: boolean;
}

/** Who is asking (the caller supplies it). */
export interface NetworkOptions {
  /** The program asking; it is asked once whether it may change network settings. */
  readonly program?: Program;
}

/** Whether the virtual network is up. */
export function enabled(): boolean {
  return isEnabled();
}

/**
 * Brings the virtual network up or down (remembered across restarts).
 *
 * A program is asked once whether it may change network settings.
 */
export async function setEnabled(on: boolean, options: NetworkOptions = {}): Promise<void> {
  await checkProgramMay(options.program, "network");
  if (on) await enable();
  else await disable();
}

/** The network's TCP/IP settings now. */
export function config(): NetworkConfig {
  const cfg = getConfig() as VnetConfig;
  return { ...cfg, dnsRecords: cfg.dnsRecords ?? [] };
}

/** What would be wrong with the settings after `changes` ("DHCP range must not include the gateway"), or null when they would work. */
export function checkConfig(changes: NetworkConfigChanges): string | null {
  const v = validateConfig(merged(changes)) as { ok: boolean; error?: string };
  return v.ok ? null : v.error || "invalid configuration";
}

/**
 * Changes the TCP/IP settings (what `changes` leaves out stays; a running network restarts on them); answers what was wrong, or null when saved.
 *
 * A program is asked once whether it may change network settings.
 */
export async function setConfig(
  changes: NetworkConfigChanges,
  options: NetworkOptions = {},
): Promise<string | null> {
  await checkProgramMay(options.program, "network");
  const problem = checkConfig(changes);
  if (problem) return problem;
  try {
    await saveConfig(merged(changes));
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

function merged(changes: NetworkConfigChanges): VnetConfig {
  const now = config();
  const pick = <K extends keyof NetworkConfigChanges>(k: K) => changes[k] ?? now[k];
  return {
    gatewayCidr: pick("gatewayCidr") as string,
    gatewayCidr6: pick("gatewayCidr6") as string,
    dhcpServerEnabled: pick("dhcpServerEnabled") as boolean,
    routerAdvertisementsEnabled: pick("routerAdvertisementsEnabled") as boolean,
    dhcpStart: pick("dhcpStart") as string,
    dhcpEnd: pick("dhcpEnd") as string,
    dnsServers: [...(pick("dnsServers") as readonly string[])],
    dnsRecords: (pick("dnsRecords") as readonly DnsRecord[]).map((r) => ({
      name: r.name,
      ip: r.ip,
    })),
  };
}

/** Whether the network reaches the Internet now, and through which relay. */
export function internet(): InternetSettings {
  const prefs = loadWanPrefs();
  return { enabled: prefs.enabled, provider: prefs.provider };
}

/** The relays the network can reach the Internet through. */
export function internetProviders(): InternetProvider[] {
  return WAN_PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    udp: p.udp === "unknown" ? "unknown" : p.udp ? "yes" : "no",
    requiresAuth: p.requiresAuth,
  }));
}

/**
 * Turns the Internet uplink on or off through `provider` (default: the one chosen now); answers what went wrong, or null.
 *
 * A relay's sign-in token and a custom relay's address stay as Settings ▸
 * Network set them. A program is asked once whether it may change network
 * settings.
 */
export async function setInternet(
  on: boolean,
  provider?: string,
  options: NetworkOptions = {},
): Promise<string | null> {
  await checkProgramMay(options.program, "network");
  const prefs = loadWanPrefs();
  if (provider !== undefined && !WAN_PROVIDERS.some((p) => p.id === provider))
    return `no relay "${provider}"`;
  return applyWanPrefs({ ...prefs, enabled: on, provider: provider ?? prefs.provider });
}
