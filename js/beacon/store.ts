// js/beacon/store.js
// Beacon's durable storage. Own IndexedDB DB `cb-beacon` with:
//   `mine` — posts YOU authored, keyed by event id. Served on feedReq so
//            followers can backfill your feed when they reconnect.
//   `seen` — a bounded cache of every post you've received (yours +
//            those you follow), keyed by id, so the reader survives reload
//            and renders instantly offline. Capped at SEEN_CAP, evicting
//            the oldest by ts when full.
//   `read` — per-post read watermark: the set of post ids marked read.
//   `meta` — small key/value (e.g. last-read counters).

const DB_NAME = "cb-beacon";
const DB_VERSION = 1;
const STORES = ["mine", "seen", "read", "meta"];

export const SEEN_CAP = 2000;

let dbPromise: Promise<unknown> = null;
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

function tx(store: string, mode: string, fn: { (os: any): any; (os: any): any; (os: any): void; (os: any): any; (os: any): void; (os: any): any; (os: any): any; (os: any): any; (os: any): any; (arg0: any): any; }) {
  return openDB().then(
    (db: { transaction: (arg0: any, arg1: any) => any; }) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const os = t.objectStore(store);
        const out = fn(os);
        t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
        t.onerror = () => reject(t.error);
      }),
  );
}

function allValues(store: string) {
  return openDB().then(
    (db: { transaction: (arg0: any, arg1: string) => { (): any; new(): any; objectStore: { (arg0: any): { (): any; new(): any; openCursor: { (): any; new(): any; }; }; new(): any; }; }; }) =>
      new Promise((resolve, reject) => {
        const out: unknown = [];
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

function allKeys(store: string) {
  return openDB().then(
    (db: { transaction: (arg0: any, arg1: string) => { (): any; new(): any; objectStore: { (arg0: any): { (): any; new(): any; getAllKeys: { (): any; new(): any; }; }; new(): any; }; }; }) =>
      new Promise((resolve, reject) => {
        const r = db.transaction(store, "readonly").objectStore(store).getAllKeys();
        r.onsuccess = () => resolve((r.result as IDBValidKey[]));
        r.onerror = () => reject(r.error);
      }),
  );
}

export async function putMyEvent(event: { sig?: string; id: any; kind?: string; author?: any; ts?: number; title?: string; body?: string; v?: number; }) {
  await tx("mine", "readwrite", (os: { put: (arg0: any, arg1: any) => any; }) => os.put(event, event.id));
}

export async function getMyEvents() {
  const all = await allValues("mine");
  return all.sort((a: { ts: number; }, b: { ts: number; }) => b.ts - a.ts);
}

export async function getMyEventsSince(ts: number) {
  const all = await allValues("mine");
  return all.filter((e: { ts: number; }) => e.ts > ts).sort((a: { ts: number; }, b: { ts: number; }) => a.ts - b.ts);
}

export async function putSeen(event: object) {
  await tx("seen", "readwrite", (os: { put: (arg0: any, arg1: any) => any; }) => os.put(event, event.id));
  const all = await allValues("seen");
  if (all.length > SEEN_CAP) {
    const oldest = all.sort((a: { ts: number; }, b: { ts: number; }) => a.ts - b.ts).slice(0, all.length - SEEN_CAP);
    await tx("seen", "readwrite", (os: { delete: (arg0: any) => void; }) => {
      for (const e of oldest) os.delete(e.id);
    });
  }
}

export async function getSeen({ limit = 500 } = {}) {
  const all = await allValues("seen");
  return all.sort((a: { ts: number; }, b: { ts: number; }) => b.ts - a.ts).slice(0, limit);
}

// Read watermark — a set of post ids the user has opened.
export async function getReadIds() {
  return new Set((await allKeys("read")).map((k: any) => String(k)));
}

export async function markRead(id: string) {
  await tx("read", "readwrite", (os: { put: (arg0: number, arg1: any) => any; }) => os.put(1, id));
}

export async function markManyRead(ids: string[]) {
  await tx("read", "readwrite", (os: { put: (arg0: number, arg1: any) => void; }) => {
    for (const id of ids) os.put(1, id);
  });
}

// Clear a post's read flag so it shows as unread again.
export async function markUnread(id: string) {
  await tx("read", "readwrite", (os: { delete: (arg0: any) => any; }) => os.delete(id));
}

// Delete one of your own posts everywhere it's stored locally. Note: peers
// who already received the broadcast keep their copy — p2p has no unsend.
export async function deleteMyEvent(id: string) {
  await tx("mine", "readwrite", (os: { delete: (arg0: any) => any; }) => os.delete(id));
  await tx("seen", "readwrite", (os: { delete: (arg0: any) => any; }) => os.delete(id));
  await tx("read", "readwrite", (os: { delete: (arg0: any) => any; }) => os.delete(id));
}
