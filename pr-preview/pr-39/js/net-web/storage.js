// Sandboxed key/value storage for page scripts. This is the ONLY
// persistence a `<?wren ?>` block can touch — it deliberately cannot
// write arbitrary VFS paths. Backed by the net-web IndexedDB DB
// (`cb-netweb`, store `kv`), so it's per-machine: a host's own site
// scripts read/write here, and the classic hit counter lives here.
//
// Values are whatever a script stores — numbers or short strings. Keys
// are script-chosen identifiers.

import { idbGet, idbPut, idbEntries, idbDelete, idbClear } from "./db.js";

const STORE = "kv";

export async function kvGet(key) {
  return idbGet(STORE, String(key));
}

export async function kvSet(key, value) {
  return idbPut(STORE, String(key), value);
}

// Used by Composer's Store inspector (a dev tool) to delete a single key or
// wipe the whole store — e.g. reset the hit counter or clear the guestbook.
export async function kvDelete(key) {
  return idbDelete(STORE, String(key));
}

export async function kvClear() {
  return idbClear(STORE);
}

// Snapshot of the whole store as a plain object — render.js injects this
// into a script's Wren environment so `Store.get(k)` reads are a pure,
// foreign-call-free map lookup.
export async function kvSnapshot() {
  const entries = await idbEntries(STORE);
  const out = {};
  for (const [k, v] of entries) out[k] = v;
  return out;
}
