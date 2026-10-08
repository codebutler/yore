import { createBrowserDatabaseCache } from "../../../sdk/system/database.ts";

// apps/beacon/service/store.ts
// Beacon's durable storage. Own IndexedDB DB `yore-beacon` with:
//   `mine` — posts YOU authored, keyed by event id. Served on feedReq so
//            followers can backfill your feed when they reconnect.
//   `seen` — a bounded cache of every post you've received (yours +
//            those you follow), keyed by id, so the reader survives reload
//            and renders instantly offline. Capped at SEEN_CAP, evicting
//            the oldest by ts when full.
//   `read` — per-post read watermark: the set of post ids marked read.
//   `meta` — small key/value (e.g. last-read counters).

const DB_NAME = "yore-beacon";
const DB_VERSION = 1;
const STORES = ["mine", "seen", "read", "meta"];

export const SEEN_CAP = 2000;

export interface BeaconEvent {
  sig?: string;
  id: string;
  kind?: string;
  author?: string;
  ts: number;
  title?: string;
  body?: string;
  v?: number;
  /** "html" for RSS-backend items (prerendered); absent/"md" for P2P posts. */
  format?: "md" | "html";
  /** Base address for relative Markdown resources. */
  baseUrl?: string;
  /** RSS item link, when the feed carried one. */
  link?: string;
}

const openDB = createBrowserDatabaseCache(
  () =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IDB open failed"));
    }),
);

function tx<T>(store: string, mode: IDBTransactionMode, fn: (os: IDBObjectStore) => T): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const t = db.transaction(store, mode);
        const os = t.objectStore(store);
        const out = fn(os);
        t.oncomplete = () => resolve(out);
        t.onerror = () => reject(t.error);
      }),
  );
}

function allValues(store: string): Promise<BeaconEvent[]> {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const out: BeaconEvent[] = [];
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

function allKeys(store: string): Promise<IDBValidKey[]> {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const r = db.transaction(store, "readonly").objectStore(store).getAllKeys();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }),
  );
}

export async function putMyEvent(event: BeaconEvent) {
  await tx("mine", "readwrite", (os) => os.put(event, event.id));
}

export async function getMyEvents() {
  const all = await allValues("mine");
  return all.sort((a, b) => b.ts - a.ts);
}

export async function getMyEventsSince(ts: number) {
  const all = await allValues("mine");
  return all.filter((e) => e.ts > ts).sort((a, b) => a.ts - b.ts);
}

export async function putSeen(event: BeaconEvent) {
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

export async function markRead(id: string) {
  await tx("read", "readwrite", (os) => os.put(1, id));
}

export async function markManyRead(ids: string[]) {
  await tx("read", "readwrite", (os) => {
    for (const id of ids) os.put(1, id);
  });
}

// Clear a post's read flag so it shows as unread again.
export async function markUnread(id: string) {
  await tx("read", "readwrite", (os) => os.delete(id));
}

// Small key/value metadata (one-shot flags, counters).
export async function getMeta(key: string): Promise<unknown> {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const r = db.transaction("meta", "readonly").objectStore("meta").get(key);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      }),
  );
}

export async function setMeta(key: string, value: unknown) {
  await tx("meta", "readwrite", (os) => os.put(value, key));
}

// Delete one of your own posts everywhere it's stored locally. Note: peers
// who already received the broadcast keep their copy — p2p has no unsend.
export async function deleteMyEvent(id: string) {
  await tx("mine", "readwrite", (os) => os.delete(id));
  await tx("seen", "readwrite", (os) => os.delete(id));
  await tx("read", "readwrite", (os) => os.delete(id));
}
