// config.ts — wan0 uplink addressing + persistence. The addressing is fixed (a
// bridged host on the existing LAN); the enabled flag, selected provider, and any
// provider credential (a Puter API token) are stored in localStorage. The
// provider registry + resolve() live in ./providers.ts — the concrete endpoint is
// resolved at enable() time, not stored, so a short-lived relay token stays fresh.
//
// Guarded localStorage access keeps this importable headless (no throw at load).

import { systemPreference } from "../../../platform/system-preferences.ts";
import {
  CUSTOM_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  providerIdForUrl,
  type CustomEndpoint,
} from "../internal/wan/providers.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

// wan0 is an L3 TUN (a routed interface), NOT a host on the LAN. These two
// constants are its internal identity, never advertised to guests (the guest's
// default route is the lwIP gateway, 10.0.2.1):
//   • WAN_ROUTER_IP is the TUN's address; index.ts gives it a /0 netmask so it
//     is lwIP's catch-all default route (every off-LAN packet forwards to it).
//   • WAN_ROUTER_MAC is the synthetic ethernet source MAC the terminator uses
//     when wrapping raw IP for the v86 slirp (sdk/system/vnet/internal/wan/wan.ts); it never
//     reaches any wire.
// Dual-stack: WAN_ROUTER_IP6 is the TUN's ULA (fdcb:0:0:2::2). The LAN ULA
// prefix (fdcb:0:0:2::/64) mirrors 10.0.2.0/24 — guests SLAAC under it from
// RAs the lwIP bridge emits (wasm patch 0007); the slirp terminates off-LAN
// IPv6 the same way it terminates IPv4.
export const WAN_ROUTER_IP = "10.0.2.2";
export const WAN_ROUTER_MAC = "52:54:00:cb:00:03";
export const WAN_ROUTER_IP6 = "fdcb:0:0:2::2";
/** Guest LAN ULA prefix (matches the IPv4 10.0.2.0/24). */
export const WAN_LAN6_PREFIX = "fdcb:0:0:2::";
export const WAN_LAN6_PREFIX_LEN = 64;

/** Public resolver that guest DNS is forwarded to over Wisp UDP. */
export const WAN_DNS_UPSTREAM = "1.1.1.1";

const WAN_STORE_KEY = systemPreference("yore.vnet.wan");
/** Set once the "Connect to the Internet?" prompt has been shown (consent.ts). */
export const UPLINK_OFFERED_KEY = systemPreference("yore.vnet.uplinkOffered");

export interface WanPrefs {
  enabled: boolean;
  /** Selected provider id (see ./providers.ts). */
  provider: string;
  /** Credential for an auth provider — Puter's API token rides in `password`. */
  credentials?: { username: string; password: string };
  /** Endpoint for the `custom` provider (your own Wisp gateway) — kept even
   *  while another provider is selected, so switching back doesn't lose it. */
  custom?: CustomEndpoint;
}

const DEFAULT_PREFS: WanPrefs = { enabled: true, provider: DEFAULT_PROVIDER_ID };

/**
 * The saved uplink prefs. The uplink is ON until the user turns it off: a
 * profile with nothing saved reaches the Internet through the default relay,
 * so no consent prompt interrupts the first lookup. A profile that answered
 * the older opt-in prompt with "Not now" (the offered flag, no saved prefs)
 * keeps that answer and stays off.
 */
export function loadWanPrefs(): WanPrefs {
  try {
    const raw = readLocalStorage(WAN_STORE_KEY);
    if (!raw) {
      const declined = readLocalStorage(UPLINK_OFFERED_KEY) === "1";
      return { ...DEFAULT_PREFS, enabled: !declined };
    }
    const parsed = JSON.parse(raw) as Omit<Partial<WanPrefs>, "credentials"> & {
      url?: string;
      credentials?: { username?: string | number | boolean | null; password?: unknown };
    };
    // Migrate the legacy { enabled, url } shape to a provider id.
    const legacyUrl = typeof parsed.url === "string" ? parsed.url : "";
    const provider =
      typeof parsed.provider === "string" && parsed.provider
        ? parsed.provider
        : legacyUrl
          ? providerIdForUrl(legacyUrl)
          : DEFAULT_PROVIDER_ID;
    const prefs: WanPrefs = { enabled: !!parsed.enabled, provider };
    if (parsed.credentials && typeof parsed.credentials.password === "string") {
      const username = parsed.credentials.username;
      prefs.credentials = {
        username: typeof username === "string" ? username : String(username ?? ""),
        password: parsed.credentials.password,
      };
    }
    if (parsed.custom && typeof parsed.custom.url === "string") {
      prefs.custom = {
        url: parsed.custom.url,
        wispVersion: parsed.custom.wispVersion === 2 ? 2 : 1,
      };
    } else if (provider === CUSTOM_PROVIDER_ID && legacyUrl) {
      // A legacy self-hosted endpoint: carry the URL onto the custom provider
      // instead of dropping it on the floor (pc#799).
      prefs.custom = { url: legacyUrl, wispVersion: 1 };
    }
    return prefs;
  } catch {
    // Storage blocked: a disable could never be saved, so fail closed.
    return { ...DEFAULT_PREFS, enabled: false };
  }
}

export function saveWanPrefs(prefs: WanPrefs): void {
  try {
    writeLocalStorage(WAN_STORE_KEY, JSON.stringify(prefs));
  } catch {
    // storage unavailable — the in-memory config still drives the session
  }
}

// Local suffixes the lwIP resolver owns (or that are never internet names) —
// used to tell an internet-bound lookup from LAN chatter for the on-demand
// uplink trigger (sdk/system/vnet.ts).
const LOCAL_DNS_SUFFIXES = [".cb", ".local", ".lan", ".home", ".internal", ".arpa"];

/**
 * Does this DNS name look like an internet destination (vs. a local/LAN name)?
 * True only for multi-label names that don't end in a known-local suffix, so the
 * "first internet access" uplink prompt never fires on LAN activity (single-label
 * NetBIOS/search names, `*.internal`, `*.local`, reverse `*.arpa`, legacy `*.cb`, …).
 */
export function looksLikeInternetName(name: string): boolean {
  const n = (name || "").trim().toLowerCase().replace(/\.$/, "");
  if (!n || !n.includes(".")) return false; // single-label → local
  return !LOCAL_DNS_SUFFIXES.some((s) => n.endsWith(s));
}

/** Parse "aa:bb:.." into bytes. */
export function macBytes(mac: string): Uint8Array {
  return new Uint8Array(mac.split(":").map((x) => parseInt(x, 16)));
}

/** Parse "a.b.c.d" into bytes. */
export function ipBytes(ip: string): Uint8Array {
  return new Uint8Array(ip.split(".").map((x) => parseInt(x, 10)));
}

/** Parse an IPv6 literal into 16 bytes (thin wrapper for codecs.parseIpv6Text). */
export { parseIpv6Text as ip6Bytes } from "../internal/wan/codecs.ts";
