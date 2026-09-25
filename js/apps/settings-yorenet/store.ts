// settings-yorenet store — the system-identity model ops. No widget/toolkit
// imports and no signals: the view owns those and calls these plain functions
// (issue #438's UI-only-view rule). Headless-clean at module load. The
// Nostr-side app settings (relay list, Blossom servers, upload audit) live
// with Chirp — today's sole consumer of public Nostr relays and Blossom —
// not here.

import { ensureNostr } from "../../../sdk/system/nostr/internal/ensure.ts";

export interface IdentityInfo {
  npub: string;
  mock: boolean;
}

export async function loadIdentity(): Promise<IdentityInfo> {
  const h = await ensureNostr();
  return { npub: h.npub, mock: !!h.mock };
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
