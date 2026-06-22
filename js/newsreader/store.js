// js/newsreader/store.js
// Newsreader's durable storage. Own IndexedDB DB `cb-newsreader` with:
//   `mine` — posts YOU authored, keyed by event id. Served on feedReq so
//            followers can backfill your feed when they reconnect.
//   `seen` — a bounded cache of every post you've received (yours +
//            those you follow), keyed by id, so the reader survives reload
//            and renders instantly offline. Capped at SEEN_CAP, evicting
//            the oldest by ts when full.
//   `read` — per-post read watermark: the set of post ids marked read.
//   `meta` — small key/value (e.g. last-read counters).

const DB_NAME = "cb-newsreader";
const DB_VERSION = 1;
const STORES = ["mine", "seen", "read", "meta"];

export const SEEN_CAP = 2000;

let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IDB open failed"));
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const os = t.objectStore(store);
        const out = fn(os);
        t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
        t.onerror = () => reject(t.error);
      }),
  );
}

function allValues(store) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const out = [];
        const r = db.transaction(store, "readonly").objectStore(store).openCursor();
        r.onsuccess = () => {
          const c = r.result;
          if (!c) return resolve(out);
          out.push(c.value);
          c.continue();
        };
        r.onerror = () => reject(r.error);
      }),
  );
}

function allKeys(store) {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const r = db.transaction(store, "readonly").objectStore(store).getAllKeys();
        r.onsuccess = () => resolve(/** @type {IDBValidKey[]} */ (r.result));
        r.onerror = () => reject(r.error);
      }),
  );
}

export async function putMyEvent(event) {
  await tx("mine", "readwrite", (os) => os.put(event, event.id));
}

export async function getMyEvents() {
  const all = await allValues("mine");
  return all.sort((a, b) => b.ts - a.ts);
}

export async function getMyEventsSince(ts) {
  const all = await allValues("mine");
  return all.filter((e) => e.ts > ts).sort((a, b) => a.ts - b.ts);
}

export async function putSeen(event) {
  await tx("seen", "readwrite", (os) => os.put(event, event.id));
  const all = await allValues("seen");
  if (all.length > SEEN_CAP) {
    const oldest = all.sort((a, b) => a.ts - b.ts).slice(0, all.length - SEEN_CAP);
    await tx("seen", "readwrite", (os) => {
      for (const e of oldest) os.delete(e.id);
    });
  }
}

export async function getSeen({ limit = 500 } = {}) {
  const all = await allValues("seen");
  return all.sort((a, b) => b.ts - a.ts).slice(0, limit);
}

// Read watermark — a set of post ids the user has opened.
export async function getReadIds() {
  return new Set((await allKeys("read")).map((k) => String(k)));
}

export async function markRead(id) {
  await tx("read", "readwrite", (os) => os.put(1, id));
}

export async function markManyRead(ids) {
  await tx("read", "readwrite", (os) => {
    for (const id of ids) os.put(1, id);
  });
}
