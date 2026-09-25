// Sandboxed key/value storage for page scripts. This is the ONLY
// persistence a `<?wren ?>` block can touch — it deliberately cannot
// write arbitrary VFS paths. Backed by the net-web IndexedDB DB
// (`yore-netweb`, store `kv`), so it's per-machine: a host's own site
// scripts read/write here, and the classic hit counter lives here.
//
// Values are whatever a script stores — numbers or short strings. Keys
// are script-chosen identifiers.
//
// Every mutation emits TOPIC_KV_CHANGED on the bus AFTER the IDB write
// resolves; the YoreNet panel's Web Site tab's Live KV view subscribes so it
// reflects a peer's POST that just ticked the counter without a manual Refresh.
// Payload is { key } for kvSet/kvDelete, null for kvClear.
//
// ── Version history (issue #59 follow-up) ────────────────────────
// Overwrites, deletes, and clears capture the PRIOR value into the
// sibling `kv-versions` store before mutating, so a misclicked Delete /
// Clear all in the YoreNet panel's Web Site tab's Store inspector (guestbook entries, hit
// counts) is recoverable. Per key: a newest-first list of
// { ts, value }, capped at KV_VERSIONS_MAX — bounded even for
// high-churn counters that tick on every page view. Restore goes
// through kvSet, which captures the current value first, so restores
// are themselves undoable. History intentionally survives kvDelete /
// kvClear (that's the recovery path); it's dropped only by
// kvDeleteVersions.

import { idbGet, idbPut, idbEntries, idbDelete, idbClear } from "./db.ts";
import { emit as busEmit } from "../../sdk/system/bus.ts";

const STORE = "kv";
const VERSIONS_STORE = "kv-versions";
const KV_VERSIONS_MAX = 5;

export const TOPIC_KV_CHANGED = "yore.netweb.kv.changed";

// Loose structural equality — kv values are numbers/short strings, but
// scripts could store small arrays/objects; JSON covers those.
function sameValue(a: unknown, b: unknown) {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

interface KvVersion {
  ts: number;
  value: unknown;
}

async function captureVersion(key: string, prior: unknown) {
  if (prior === null || prior === undefined) return;
  const list = ((await idbGet(VERSIONS_STORE, key)) as KvVersion[] | null) || [];
  list.unshift({ ts: Date.now(), value: prior });
  if (list.length > KV_VERSIONS_MAX) list.length = KV_VERSIONS_MAX;
  await idbPut(VERSIONS_STORE, key, list);
}

export async function kvGet(key: string) {
  return idbGet(STORE, String(key));
}

export async function kvSet(key: string, value: unknown) {
  const k = String(key);
  const prior = await idbGet(STORE, k);
  if (prior !== null && !sameValue(prior, value)) await captureVersion(k, prior);
  const r = await idbPut(STORE, k, value);
  busEmit(TOPIC_KV_CHANGED, { key: k });
  return r;
}

// Used by Spin's Store inspector (a dev tool) to delete a single key or
// wipe the whole store — e.g. reset the hit counter or clear the guestbook.
export async function kvDelete(key: string) {
  const k = String(key);
  await captureVersion(k, await idbGet(STORE, k));
  const r = await idbDelete(STORE, k);
  busEmit(TOPIC_KV_CHANGED, { key: k });
  return r;
}

export async function kvClear() {
  const entries = (await idbEntries(STORE)) as [string, unknown][];
  for (const [k, v] of entries) {
    await captureVersion(String(k), v);
  }
  const r = await idbClear(STORE);
  busEmit(TOPIC_KV_CHANGED, null);
  return r;
}

// Snapshot of the whole store as a plain object — render.js injects this
// into a script's Wren environment so `Store.get(k)` reads are a pure,
// foreign-call-free map lookup.
export async function kvSnapshot() {
  const entries = (await idbEntries(STORE)) as [string, unknown][];
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) out[k] = v;
  return out;
}

// ── Version API (consumed by the YoreNet panel's Web Site tab's Live KV view) ─────────

// Newest-first [{ ts, value }] for a key; [] when no history.
export async function kvVersions(key: string): Promise<KvVersion[]> {
  return ((await idbGet(VERSIONS_STORE, String(key))) as KvVersion[] | null) || [];
}

// Keys that have history — includes keys whose live value was deleted,
// so the inspector can surface them for recovery.
export async function kvVersionedKeys() {
  const entries = (await idbEntries(VERSIONS_STORE)) as [string, unknown][];
  return entries.map(([k]) => String(k));
}

// Write a prior value back. Plain kvSet — the current value (if any)
// gets captured first, so a restore never destroys state.
export async function kvRestore(key: string, value: unknown) {
  return kvSet(key, value);
}

// Drop a key's history outright (the only way history goes away).
export async function kvDeleteVersions(key: string) {
  return idbDelete(VERSIONS_STORE, String(key));
}
