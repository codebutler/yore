// config.ts — wan0 uplink addressing + Phase-1 persistence. The addressing is
// fixed (a bridged host on the existing LAN); the enabled flag + endpoint are
// stored in localStorage. Phase 1 ships a hard-coded demo endpoint behind the
// flag; the provider picker + Puter login land in Phase 2.
//
// Guarded localStorage access keeps this importable headless (no throw at load).

/** wan0's addresses on the LAN — distinct from the lwIP gateway (10.0.2.1). */
export const WAN_ROUTER_IP = "10.0.2.2";
export const WAN_ROUTER_MAC = "52:54:00:cb:00:03";

/** Public resolver that guest DNS is forwarded to over Wisp UDP. */
export const WAN_DNS_UPSTREAM = "1.1.1.1";

/** Default demo Wisp gateway (Mercury's public server). */
export const DEFAULT_WISP_URL = "wss://wisp.mercurywork.shop/";

const WAN_STORE_KEY = "cb.vnet.wan";

export interface WanPrefs {
  enabled: boolean;
  url: string;
}

const DEFAULT_PREFS: WanPrefs = { enabled: false, url: DEFAULT_WISP_URL };

export function loadWanPrefs(): WanPrefs {
  try {
    const raw = localStorage.getItem(WAN_STORE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<WanPrefs>;
    return {
      enabled: !!parsed.enabled,
      url: typeof parsed.url === "string" && parsed.url ? parsed.url : DEFAULT_WISP_URL,
    };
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
