// Persistent storage for the cryptographic identity record (keypairs
// + the small bag of metadata `identity.js` hangs off them). Lives in
// its own `cb-identity` IndexedDB so the core identity layer doesn't
// reach into app-specific schemas. On first read, transparently
// migrates the legacy record out of the `cb-chat` DB (where it used
// to share space with Buzz's buddies/messages/rooms stores) — so
// existing installs don't lose their keypair.

const DB_NAME = "cb-identity";
const DB_VERSION = 1;
const STORE = "identity";
const KEY = "me";

// Legacy location (Buzz's DB). Kept here as a one-way migration
// source, NOT as a permanent dependency. Once an install has a record
// in cb-identity, the legacy read is bypassed forever. The legacy
// store can be removed via a schema bump on apps/buzz/storage.js
// in a later pass — leaving it in place costs nothing.
const LEGACY_DB_NAME = "cb-chat";
const LEGACY_STORE = "identity";

// The persisted identity record. Written by identity.ts (which owns the
// shape); this layer only stores/retrieves it. Legacy records may lack
// the newer optional fields.
export interface IdentityRecord {
  signingPubkey: string;
  signingPrivKey: Uint8Array<ArrayBuffer>;
  ecdhPubkey: string;
  ecdhPrivKey: Uint8Array<ArrayBuffer>;
  screenName: string | null;
  profile?: string;
  prefs?: Record<string, string | boolean | Record<string, unknown>>;
  createdTs?: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqP<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readLegacyIdentity() {
  // Probe the legacy DB without triggering its upgrade path — we don't
  // want to create the cb-chat database here if the user has never
  // opened Buzz. indexedDB.databases() (where supported) tells us
  // up front whether cb-chat exists; if not, skip the read.
  if (typeof indexedDB.databases === "function") {
    try {
      const list = await indexedDB.databases();
      if (!list.some((d) => d.name === LEGACY_DB_NAME)) return null;
    } catch {
      /* fall through and just try the open */
    }
  }
  // Open at version 1 to match what Buzz's storage.js uses. If the
  // user's cb-chat DB is at a higher version, this would fail; the
  // catch below treats that as "no legacy" and we move on.
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open(LEGACY_DB_NAME, 1);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error("legacy db blocked"));
    });
    if (!db.objectStoreNames.contains(LEGACY_STORE)) {
      db.close();
      return null;
    }
    const rec = await reqP<IdentityRecord | undefined>(
      db.transaction(LEGACY_STORE).objectStore(LEGACY_STORE).get(KEY),
    );
    db.close();
    return rec || null;
  } catch (e) {
    console.warn("[identity-storage] legacy probe failed:", e);
    return null;
  }
}

export async function getIdentity(): Promise<IdentityRecord | null> {
  const db = await openDb();
  const rec = await reqP<IdentityRecord | undefined>(
    db.transaction(STORE).objectStore(STORE).get(KEY),
  );
  if (rec) return rec;
  // Empty new DB — try the one-time legacy migration.
  const legacy = await readLegacyIdentity();
  if (legacy) {
    await setIdentity(legacy);
    return legacy;
  }
  return null;
}

export async function setIdentity(rec: IdentityRecord) {
  const db = await openDb();
  return reqP(db.transaction(STORE, "readwrite").objectStore(STORE).put(rec, KEY));
}
