// Persisted Wire settings — share roots, hot list, wishlist. Tiny
// localStorage wrappers; the IDB-backed partial-download state lives
// separately in partials-db.js.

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
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function write<T>(key: string, value: T[]) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function getShareRoots(): string[] {
  const roots = read<string>(KEY_ROOTS, ["/Home/Shared"]);
  // Always at least one root; if the user removed them all, restore default.
  return roots.length ? roots : ["/Home/Shared"];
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
