// Persistent storage for the cryptographic identity record (Nostr secp
// key + the small bag of metadata `identity.ts` hangs off them). Lives in
// its own `yore-identity` IndexedDB so the core identity layer doesn't
// reach into app-specific schemas.
//
// Schema v2 wiped Ed25519 + X25519 records (toy cutover to Nostr secp —
// no migration). Legacy `yore-chat` identity probe is gone for the same
// reason: restoring an old keypair would leave us on the wrong curve.

const DB_NAME = "yore-identity";
const DB_VERSION = 2;
const STORE = "identity";
const KEY = "me";

// The persisted identity record. Written by identity.ts (which owns the
// shape); this layer only stores/retrieves it.
export interface IdentityRecord {
  nostrPrivKey: Uint8Array<ArrayBuffer>;
  nostrPubkey: string;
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
      // Wipe on every version bump — toy crypto cutovers don't migrate.
      if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE);
      db.createObjectStore(STORE);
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

export async function getIdentity(): Promise<IdentityRecord | null> {
  const db = await openDb();
  const rec = await reqP<IdentityRecord | undefined>(
    db.transaction(STORE).objectStore(STORE).get(KEY),
  );
  if (!rec) return null;
  // Reject anything that isn't a 32-byte secp secret (stale shapes).
  const priv = rec.nostrPrivKey;
  if (
    !priv ||
    !(priv instanceof Uint8Array) ||
    priv.byteLength !== 32 ||
    typeof rec.nostrPubkey !== "string" ||
    !/^[0-9a-f]{64}$/i.test(rec.nostrPubkey)
  ) {
    return null;
  }
  return rec;
}

export async function setIdentity(rec: IdentityRecord) {
  const db = await openDb();
  return reqP(db.transaction(STORE, "readwrite").objectStore(STORE).put(rec, KEY));
}
