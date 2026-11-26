// Persisted Wire settings — share roots, hot list, wishlist. Stored via
// app-state.ts's storage wrapper (routed through sdk/system/prefs/app-state.ts's loose seam —
// this file is nodom-checked, and `localStorage` isn't declared under the
// webworker lib); the IDB-backed partial-download state lives separately in
// partials-db.js.

import { storage } from "../../sdk/system/prefs/app-state.ts";
import { folder } from "../../sdk/system/files.ts";

const KEY_ROOTS = "cb:wire:shareRoots";
const KEY_HOT = "cb:wire:hotlist";
const KEY_WISHLIST = "cb:wire:wishlist";

export interface HotListEntry {
  pubkey: string;
  screenName?: string;
}

export interface WishlistEntry {
  id: string;
  query: string;
  kind: string | null;
  hits: number;
}

function read<T>(key: string, fallback: T[]): T[] {
  try {
    const raw = storage.get(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown[]) {
  try {
    storage.set(key, JSON.stringify(value));
  } catch {
    // pre-change behavior: a throwing JSON.stringify (e.g. a circular value)
    // is swallowed, same as the classic try/catch around localStorage.setItem.
  }
}

export function getShareRoots(): string[] {
  const roots = read<string>(KEY_ROOTS, [folder("shared")]);
  // Always at least one root; if the user removed them all, restore default.
  return roots.length ? roots : [folder("shared")];
}
export function setShareRoots(arr: string[]) {
  write(KEY_ROOTS, arr);
}

export function getHotList(): HotListEntry[] {
  return read<HotListEntry>(KEY_HOT, []);
}
export function setHotList(arr: HotListEntry[]) {
  write(KEY_HOT, arr);
}

export function getWishlist(): WishlistEntry[] {
  return read<WishlistEntry>(KEY_WISHLIST, []);
}
export function setWishlist(arr: WishlistEntry[]) {
  write(KEY_WISHLIST, arr);
}
