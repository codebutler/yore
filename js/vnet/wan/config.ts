// config.ts — wan0 uplink addressing + persistence. The addressing is fixed (a
// bridged host on the existing LAN); the enabled flag, selected provider, and any
// provider credential (a Puter API token) are stored in localStorage. The
// provider registry + resolve() live in ./providers.ts — the concrete endpoint is
// resolved at enable() time, not stored, so a short-lived relay token stays fresh.
//
// Guarded localStorage access keeps this importable headless (no throw at load).

import { DEFAULT_PROVIDER_ID, providerIdForUrl } from "./providers.ts";

/** wan0's addresses on the LAN — distinct from the lwIP gateway (10.0.2.1). */
export const WAN_ROUTER_IP = "10.0.2.2";
export const WAN_ROUTER_MAC = "52:54:00:cb:00:03";

/** Public resolver that guest DNS is forwarded to over Wisp UDP. */
export const WAN_DNS_UPSTREAM = "1.1.1.1";

const WAN_STORE_KEY = "cb.vnet.wan";

export interface WanPrefs {
  enabled: boolean;
  /** Selected provider id (see ./providers.ts). */
  provider: string;
  /** Credential for an auth provider — Puter's API token rides in `password`. */
  credentials?: { username: string; password: string };
}

const DEFAULT_PREFS: WanPrefs = { enabled: false, provider: DEFAULT_PROVIDER_ID };

export function loadWanPrefs(): WanPrefs {
  try {
    const raw = localStorage.getItem(WAN_STORE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<WanPrefs> & { url?: string };
    // Migrate the legacy { enabled, url } shape to a provider id.
    const provider =
      typeof parsed.provider === "string" && parsed.provider
        ? parsed.provider
        : typeof parsed.url === "string"
          ? providerIdForUrl(parsed.url)
          : DEFAULT_PROVIDER_ID;
    const prefs: WanPrefs = { enabled: !!parsed.enabled, provider };
    if (parsed.credentials && typeof parsed.credentials.password === "string") {
      prefs.credentials = {
        username: String(parsed.credentials.username ?? ""),
        password: parsed.credentials.password,
      };
    }
    return prefs;
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveWanPrefs(prefs: WanPrefs): void {
  try {
    localStorage.setItem(WAN_STORE_KEY, JSON.stringify(prefs));
  } catch {
    // storage unavailable — the in-memory config still drives the session
  }
}

/** Parse "aa:bb:.." into bytes. */
export function macBytes(mac: string): Uint8Array {
  return new Uint8Array(mac.split(":").map((x) => parseInt(x, 16)));
}

/** Parse "a.b.c.d" into bytes. */
export function ipBytes(ip: string): Uint8Array {
  return new Uint8Array(ip.split(".").map((x) => parseInt(x, 10)));
}
