// Per-instance identity for the net-fs subsystem. Independent of Buddies'
// identity. A random hostname (visible to peers as the folder name under
// /Network) and a stable pubkey (used as the inode-id namespace for VFS
// entries served from this machine).
//
// Persisted in its own IndexedDB DB (`cb-netfs`, store `identity`,
// key `'me'`) so wiping Buddies doesn't wipe the network-share identity
// and vice versa.

import { randomHostname } from './hostnames.js';

const DB_NAME = 'cb-netfs';
const DB_VERSION = 1;
const STORE = 'identity';
const KEY = 'me';

let dbPromise = null;
let cached = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IDB open failed'));
  });
  return dbPromise;
}

function reqAsync(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readRecord() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readonly');
    const r = t.objectStore(STORE).get(KEY);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => reject(r.error);
  });
}

async function writeRecord(rec) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).put(rec, KEY);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

// 16 random bytes as hex. Plays the role of a stable per-instance ID;
// not used for crypto yet, but the same shape lets us upgrade to a real
// Ed25519 pubkey later without churn on consumers (paths, inode ids).
function freshPubkey() {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function getIdentity() {
  if (cached) return cached;
  let rec = await readRecord();
  if (!rec) {
    rec = {
      pubkey: freshPubkey(),
      hostname: randomHostname(),
      createdTs: Date.now(),
    };
    await writeRecord(rec);
  }
  cached = rec;
  return cached;
}

export async function setHostname(name) {
  // Mutate the cached record in place so anyone holding a reference
  // (e.g. lobby.js after start()) immediately sees the new hostname.
  if (!cached) await getIdentity();
  cached.hostname = name;
  await writeRecord(cached);
  return cached;
}
