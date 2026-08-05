// settings-yorenet store — the system-identity + relay-list model ops. No
// widget/toolkit imports and no signals: the view owns those and calls these
// plain functions (issue #438's UI-only-view rule). Headless-clean at module
// load — the nostr modules it imports only touch localStorage/IDB at call
// time. Blossom media settings (servers + upload audit) live with Chirp —
// today's sole Blossom consumer — not here.

import { ensureNostr } from "../../nostr/ensure.ts";
import { userRelays, setUserRelays, DEFAULT_RELAYS } from "../../nostr/relays.ts";
import { buildRelayList } from "../../chirp/nip.ts";

export interface IdentityInfo {
  npub: string;
  mock: boolean;
}

export async function loadIdentity(): Promise<IdentityInfo> {
  const h = await ensureNostr();
  return { npub: h.npub, mock: !!h.mock };
}

export function loadRelays(): string[] {
  return userRelays();
}

export function defaultRelays(): string[] {
  return [...DEFAULT_RELAYS];
}

/** Normalize a typed relay URL (bare hostnames get wss://); null when it
 *  isn't a usable ws(s):// URL. */
export function normalizeRelayUrl(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : "wss://" + s;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "wss:" && u.protocol !== "ws:") return null;
    if (!u.hostname) return null;
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

/** Persist the relay list locally and publish it as NIP-65 kind 10002. */
export async function publishRelays(urls: string[]): Promise<void> {
  setUserRelays(urls);
  const h = await ensureNostr();
  await h.publish(buildRelayList(urls));
}

// ── pure formatting ──

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}
