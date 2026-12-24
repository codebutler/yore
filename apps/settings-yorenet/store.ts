// settings-yorenet store — the system-identity model ops. No widget/toolkit
// imports and no signals: the view owns those and calls these plain functions
// (issue #438's UI-only-view rule). Headless-clean at module load. The
// Nostr-side app settings (relay list, Blossom servers, upload audit) live
// with Chirp — today's sole consumer of public Nostr relays and Blossom —
// not here.

import { account } from "../../sdk/system/nostr.ts";
import type { ShareAnswer } from "../../sdk/system/sharing.ts";

export interface IdentityInfo {
  npub: string;
  mock: boolean;
}

export async function loadIdentity(): Promise<IdentityInfo> {
  const h = await account();
  return { npub: h.npub, mock: h.mock };
}

// ── sharing a folder ──

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const HIDDEN_FOLDER = "This folder can hold passwords and keys. It can’t be shared.";

/** What the user is told of the folder `path` (from the home folder) that was
 *  not shared, beside `shared`; null when there is nothing to tell. */
export function shareRefusal(
  answer: ShareAnswer,
  path: string,
  shared: readonly string[],
): string | null {
  const name = baseName(path);
  switch (answer) {
    case "added":
      return null;
    case "hidden":
      return HIDDEN_FOLDER;
    case "inside": {
      const outer = shared.find((each) => path.startsWith(`${each}/`)) ?? "";
      return `“${name}” is already shared with “${baseName(outer)}”.`;
    }
    case "holds": {
      const inner = shared.find((each) => each.startsWith(`${path}/`)) ?? "";
      return `“${baseName(inner)}” in this folder is already shared. Stop sharing it first.`;
    }
    case "duplicate":
      return `“${name}” is already shared.`;
    case "unshared":
      return `Sharing “${name}” was stopped meanwhile.`;
    case "reserved":
      return path === ""
        ? "Your whole home folder can’t be shared. Choose a folder in it."
        : `“${name}” is used by Yore itself and can’t be shared. Choose another folder.`;
  }
}

// ── pure formatting ──

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${String(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${String(v < 10 ? v.toFixed(1) : Math.round(v))} ${String(units[i])}`;
}
