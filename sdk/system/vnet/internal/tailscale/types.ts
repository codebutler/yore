// types.ts — Tailscale state shapes and localStorage preference persistence.
// Pure and headless-safe: reads/writes through sdk/platform/storage.ts.

import { readLocalStorage, writeLocalStorage } from "../../../../platform/storage.ts";
import { systemPreference } from "../../../../platform/system-preferences.ts";

export type TailscaleBackendState =
  | "NoState"
  | "InUseOtherUser"
  | "NeedsLogin"
  | "NeedsMachineAuth"
  | "Stopped"
  | "Starting"
  | "Running";

export interface TailscaleSelfNode {
  readonly name: string;
  readonly hostName: string;
  readonly addresses: readonly string[];
  readonly online: boolean;
  readonly machineStatus: string;
}

export interface TailscalePeer {
  readonly id: string;
  readonly name: string;
  readonly hostName: string;
  readonly os: string;
  readonly addresses: readonly string[];
  readonly online: boolean;
}

export interface TailscaleExtraDnsRecord {
  readonly name: string;
  readonly type: string;
  readonly value: string;
}

export interface TailscaleNetMap {
  readonly tailnetName: string;
  readonly magicDNSSuffix: string;
  readonly magicDNSEnabled: boolean;
  readonly self: TailscaleSelfNode;
  readonly peers: readonly TailscalePeer[];
  readonly extraRecords?: readonly TailscaleExtraDnsRecord[];
  readonly subnetRoutes?: readonly string[];
  readonly lockedOut?: boolean;
}

export interface TailscalePrefs {
  readonly enabled: boolean;
  readonly hostname: string;
}

export type TailscalePhase =
  | "off"
  | "loading"
  | "starting"
  | "needs-login"
  | "running"
  | "stopped"
  | "error";

export interface TailscaleStatus {
  readonly enabled: boolean;
  readonly phase: TailscalePhase;
  readonly backendState: TailscaleBackendState;
  readonly hostname: string;
  readonly tailnetName: string | null;
  readonly magicDNSSuffix: string | null;
  readonly magicDNSEnabled: boolean;
  readonly ipv4: string | null;
  readonly ipv6: string | null;
  readonly dnsName: string | null;
  readonly authUrl: string | null;
  readonly error: string | null;
  readonly peers: readonly TailscalePeer[];
  readonly routes: readonly string[];
}

export const TAILSCALE_CONTROL_URL = "https://controlplane.tailscale.com";
export const TAILSCALE_CGNAT_CIDR = "100.64.0.0/10";
export const TAILSCALE_IPV6_CIDR = "fd7a:115c:a1e0::/48";

const PREFS_KEY = systemPreference("yore.vnet.tailscale");
const DEFAULT_PREFS: TailscalePrefs = { enabled: false, hostname: "yore" };

/** Sanitize a hostname for Tailscale (DNS label chars, 1..63 chars). */
export function normalizeTailscaleHostname(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  return cleaned || "yore";
}

export function loadTailscalePrefs(): TailscalePrefs {
  try {
    const raw = readLocalStorage(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<TailscalePrefs>;
    return {
      enabled: Boolean(parsed.enabled),
      hostname:
        typeof parsed.hostname === "string"
          ? normalizeTailscaleHostname(parsed.hostname)
          : DEFAULT_PREFS.hostname,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveTailscalePrefs(prefs: TailscalePrefs): void {
  try {
    writeLocalStorage(
      PREFS_KEY,
      JSON.stringify({
        enabled: prefs.enabled,
        hostname: normalizeTailscaleHostname(prefs.hostname),
      }),
    );
  } catch {
    // Storage unavailable; keep in-memory state.
  }
}

export function defaultTailscaleStatus(prefs: TailscalePrefs = DEFAULT_PREFS): TailscaleStatus {
  return {
    enabled: prefs.enabled,
    phase: "off",
    backendState: "NoState",
    hostname: prefs.hostname,
    tailnetName: null,
    magicDNSSuffix: null,
    magicDNSEnabled: false,
    ipv4: null,
    ipv6: null,
    dnsName: null,
    authUrl: null,
    error: null,
    peers: [],
    routes: [],
  };
}
