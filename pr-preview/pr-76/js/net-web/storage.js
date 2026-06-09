// Sandboxed key/value storage for page scripts. This is the ONLY
// persistence a `<?wren ?>` block can touch — it deliberately cannot
// write arbitrary VFS paths. Backed by the net-web IndexedDB DB
// (`cb-netweb`, store `kv`), so it's per-machine: a host's own site
// scripts read/write here, and the classic hit counter lives here.
//
// Values are whatever a script stores — numbers or short strings. Keys
// are script-chosen identifiers.
//
// Every mutation emits TOPIC_KV_CHANGED on the bus AFTER the IDB write
// resolves; the Server app's Live KV view subscribes so it reflects a
// peer's POST that just ticked the counter without a manual Refresh.
// Payload is { key } for kvSet/kvDelete, null for kvClear.

import { idbGet, idbPut, idbEntries, idbDelete, idbClear } from "./db.js";
import { emit as busEmit } from "../bus.js";

const STORE = "kv";

export const TOPIC_KV_CHANGED = "cb.netweb.kv.changed";

export async function kvGet(key) {
  return idbGet(STORE, String(key));
}

export async function kvSet(key, value) {
  const r = await idbPut(STORE, String(key), value);
  busEmit(TOPIC_KV_CHANGED, { key: String(key) });
  return r;
}

// Used by Weave's Store inspector (a dev tool) to delete a single key or
// wipe the whole store — e.g. reset the hit counter or clear the guestbook.
export async function kvDelete(key) {
  const r = await idbDelete(STORE, String(key));
  busEmit(TOPIC_KV_CHANGED, { key: String(key) });
  return r;
}

export async function kvClear() {
  const r = await idbClear(STORE);
  busEmit(TOPIC_KV_CHANGED, null);
  return r;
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
