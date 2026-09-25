// Net-fs machine settings: the hostname peers see as the folder name under
// /Neighbors, plus which paths this desktop shares.
//
// The PUBKEY IS NOT OURS. It is the one system identity from sdk/system/identity.ts —
// the Nostr secp256k1 x-only key (64-hex) created at Log On. This subsystem
// used to mint its OWN random 16-byte id here, which meant one desktop
// announced two different keys for itself: Remote Shell advertised the system
// key while file sharing, Surf and every yore6 address used the random one,
// and the YoreNet panel showed the npub next to a URL built from the other.
// There is now exactly one key per machine; only the display name and the
// share list are stored locally.
//
// Persisted in its own IndexedDB DB (`yore-netfs`, store `identity`,
// key `'me'`) so the share settings survive independently of the keypair.

import { randomHostname } from "./hostnames.ts";
import { DEFAULT_SHARED } from "./protocol.ts";
import { property as busProperty } from "../../sdk/system/bus.ts";
import { loadOrCreate } from "../../sdk/system/identity.ts";

const DB_NAME = "yore-netfs";
const DB_VERSION = 1;
const STORE = "identity";
const KEY = "me";

// Bus properties mirroring the persisted state. Initial values match the
// defaults applied when no identity record exists yet; getIdentity()
// updates them once the IDB record is loaded.
export const TOPIC_SHARED_PATHS = "yore.netfs.shared-paths";
export const TOPIC_SHARING_ENABLED = "yore.netfs.enabled";
export const sharedPathsProp = busProperty(TOPIC_SHARED_PATHS, [DEFAULT_SHARED]);
export const sharingEnabledProp = busProperty(TOPIC_SHARING_ENABLED, true);

export interface NetFsIdentity {
  pubkey: string;
  hostname: string;
  sharedPaths: string[];
  sharingEnabled: boolean;
  createdTs?: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let cached: NetFsIdentity | null = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IDB open failed"));
  });
  return dbPromise;
}

async function readRecord(): Promise<NetFsIdentity | null> {
  const db = await openDB();
  return new Promise<NetFsIdentity | null>((resolve, reject) => {
    const t = db.transaction(STORE, "readonly");
    const r = t.objectStore(STORE).get(KEY);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => reject(r.error);
  });
}

async function writeRecord(rec: NetFsIdentity) {
  const db = await openDB();
  return new Promise<void>((resolve, reject) => {
    const t = db.transaction(STORE, "readwrite");
    t.objectStore(STORE).put(rec, KEY);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

// The machine's pubkey — the system identity's Nostr x-only key (64-hex).
// Minting one here is exactly the bug this module used to have; always go
// through sdk/system/identity.ts so every subsystem announces the same key.
async function machinePubkey(): Promise<string> {
  return (await loadOrCreate()).nostrPubkey;
}

export async function getIdentity() {
  if (cached) return cached;
  // The key comes from the system identity, never from the stored record —
  // a record written before unification still carries the retired 16-byte
  // random id, and it must not win.
  const pubkey = await machinePubkey();
  let rec = await readRecord();
  if (!rec) {
    rec = {
      pubkey,
      hostname: randomHostname(),
      sharedPaths: [DEFAULT_SHARED],
      sharingEnabled: true,
      createdTs: Date.now(),
    };
    await writeRecord(rec);
  } else {
    let dirty = false;
    if (rec.pubkey !== pubkey) {
      rec.pubkey = pubkey;
      dirty = true;
    }
    if (!Array.isArray(rec.sharedPaths)) {
      rec.sharedPaths = [DEFAULT_SHARED];
      dirty = true;
    }
    if (typeof rec.sharingEnabled !== "boolean") {
      rec.sharingEnabled = true;
      dirty = true;
    }
    if (dirty) await writeRecord(rec);
  }
  cached = rec;
  // Push the persisted values onto the bus props so sync getters and any
  // .on() handlers reflect what's actually stored. set() is a no-op when
  // the value already matches the (Object.is-equal) default.
  sharedPathsProp.set([...rec.sharedPaths]);
  sharingEnabledProp.set(rec.sharingEnabled !== false);
  return cached;
}

// Sync read of the loaded identity record (pubkey + hostname), or null
// before getIdentity() has resolved once. Lets net-fs / net-web recognize
// "me" (loopback + listing your own machine under /Neighbors or Surf)
// without awaiting.
export function getIdentitySync() {
  return cached;
}

export async function setHostname(name: string) {
  // Mutate the cached record in place so anyone holding a reference
  // (e.g. lobby.js after start()) immediately sees the new hostname.
  const rec = cached ?? (await getIdentity());
  rec.hostname = name;
  await writeRecord(rec);
  return rec;
}

// Remote-relative paths (e.g. '/Shared', '/Photos') — no /Home prefix.
// Host.js gates list/stat/read/write against this set.
export async function getSharedPaths() {
  await getIdentity();
  return sharedPathsProp.get();
}

// Sync read for renderers that need to decide overlay glyphs without
// awaiting IDB. Falls back to the default before identity has loaded
// (the bus property's initial value covers that case).
export function getSharedPathsSync() {
  return [...sharedPathsProp.get()];
}

export async function setSharedPaths(paths: string[]) {
  const rec = cached ?? (await getIdentity());
  const cleaned = [
    ...new Set((paths || []).map(normalizeSharedPath).filter((p): p is string => !!p)),
  ];
  rec.sharedPaths = cleaned;
  await writeRecord(rec);
  sharedPathsProp.set(cleaned);
  return [...cleaned];
}

// Master switch for the file-sharing service. When false, host.js
// refuses all peer requests (peers see EOFFLINE-ish silence — we just
// don't respond), and lobby/host startup is skipped. Persisted on the
// identity record so it survives reloads.
export async function getSharingEnabled() {
  await getIdentity();
  return sharingEnabledProp.get();
}

export function getSharingEnabledSync() {
  return sharingEnabledProp.get();
}

export async function setSharingEnabled(enabled: boolean) {
  const rec = cached ?? (await getIdentity());
  rec.sharingEnabled = !!enabled;
  await writeRecord(rec);
  sharingEnabledProp.set(rec.sharingEnabled);
  return rec.sharingEnabled;
}

function normalizeSharedPath(p: string) {
  if (typeof p !== "string") return null;
  const trimmed = p.trim();
  if (!trimmed) return null;
  const withSlash = trimmed.startsWith("/") ? trimmed : "/" + trimmed;
  const collapsed = withSlash.replace(/\/+/g, "/").replace(/\/+$/, "");
  return collapsed || null;
}
