// js/chirp/store.js
// Chirp's durable storage. Own IndexedDB DB `cb-chirp` with two stores:
//   `mine` — events YOU authored, keyed by event id. Served on feedReq so
//            followers can backfill your timeline.
//   `seen` — a bounded cache of every event you've received (yours +
//            others'), keyed by id, so the Firehose/Following feeds
//            survive reload and render instantly offline. Capped at
//            SEEN_CAP, evicting the oldest by ts when full.
// Independent of the net-web DB; nothing shared.

const DB_NAME = "cb-chirp";
const DB_VERSION = 3;
const STORES = ["mine", "seen", "media", "meta"];

export const SEEN_CAP = 1000;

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

export async function putMyEvent(event) {
  await tx("mine", "readwrite", (os) => os.put(event, event.id));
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

export async function getSeen({ limit = 200 } = {}) {
  const all = await allValues("seen");
  return all.sort((a, b) => b.ts - a.ts).slice(0, limit);
}

// Media blobs, keyed by content hash. Served on `mreq`; cached on receipt.
export async function putMedia(hash, rec) {
  await tx("media", "readwrite", (os) => os.put(rec, hash));
}

export async function getMedia(hash) {
  return (await tx("media", "readonly", (os) => os.get(hash))) || null;
}

export async function hasMedia(hash) {
  return (await getMedia(hash)) != null;
}

// Small key/value meta (e.g. the notifications last-read watermark).
export async function getLastReadTs() {
  const v = await tx("meta", "readonly", (os) => os.get("notifLastRead"));
  return typeof v === "number" ? v : 0;
}

export async function setLastReadTs(ts) {
  await tx("meta", "readwrite", (os) => os.put(ts, "notifLastRead"));
}
