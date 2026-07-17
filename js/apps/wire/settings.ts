// Persisted Wire settings — share roots, hot list, wishlist. Tiny
// localStorage wrappers; the IDB-backed partial-download state lives
// separately in partials-db.js.

const KEY_ROOTS = "cb:wire:shareRoots";
const KEY_HOT = "cb:wire:hotlist";
const KEY_WISHLIST = "cb:wire:wishlist";

function read(key: string, fallback: string[]) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: any) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export function getShareRoots() {
  const roots = read(KEY_ROOTS, ["/Home/Shared"]);
  // Always at least one root; if the user removed them all, restore default.
  return roots.length ? roots : ["/Home/Shared"];
}
export function setShareRoots(arr: any[]) {
  write(KEY_ROOTS, arr);
}

export function getHotList() {
  return read(KEY_HOT, []);
} // [{ pubkey, screenName }]
export function setHotList(arr: any) {
  write(KEY_HOT, arr);
}

export function getWishlist() {
  return read(KEY_WISHLIST, []);
} // [{ id, query, kind, hits:0 }]
export function setWishlist(arr: any) {
  write(KEY_WISHLIST, arr);
}
