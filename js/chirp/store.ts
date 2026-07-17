// js/chirp/store.js
// Chirp's durable storage. Own IndexedDB DB `cb-chirp` with these stores:
//   `mine`  — events YOU authored, keyed by event id. Served on feedReq so
//             followers can backfill your timeline.
//   `seen`  — a bounded cache of every event you've received (yours +
//             others'), keyed by id, so the Firehose/Following feeds
//             survive reload and render instantly offline. Capped at
//             SEEN_CAP, evicting the oldest by ts when full.
//   `relay` — when "be a relay" mode is on, the aggregated store of EVERY
//             verified event seen in cb-feed (everyone's, not just yours),
//             keyed by id, so the relay can re-serve a followed author's
//             posts even while that author is offline. Capped at RELAY_CAP,
//             evicting the oldest by ts. Unlike `seen` (a personal view
//             cache) the relay store holds others' content as a service —
//             the operator's blocklist does NOT censor it (signatures
//             already prevent forgery).
//   `rmedia`— relay-cached media blobs keyed by content hash (capped).
//   `profiles`— the latest signed "profile" metadata event per author, keyed
//             by author pubkey (latest-wins by ts). Drives avatars/bio/links;
//             survives reload so a profile renders instantly offline.
//   `meta`  — small key/value flags (notifications watermark, relay toggle).
// Independent of the net-web DB; nothing shared.

import type { ChirpEvent, ProfileEvent } from "../apps/chirp/store.ts";
import { matchesQuery } from "./protocol.ts";

const DB_NAME = "cb-chirp";
const DB_VERSION = 5;
const STORES = ["mine", "seen", "media", "meta", "relay", "rmedia", "profiles"];

export const SEEN_CAP = 1000;
// A relay aggregates everyone's events, so its caps are larger than the
// per-user seen cache. Eviction is oldest-first (by ts for events, by
// cachedAt for media) and the dropped count is returned to the caller so
// net.js can log() it — never a silent truncation.
export const RELAY_CAP = 5000;
export const RELAY_MEDIA_CAP = 500;

export interface MediaRec {
  blob: Blob;
  mime: string;
  w?: number;
  h?: number;
}

export interface RelayMediaRec extends MediaRec {
  cachedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;
function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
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

// fn typically returns an IDBRequest (get/put/delete); on completion we
// unwrap its `.result` when present, else resolve whatever fn returned
// (e.g. undefined for a bare os.clear()/loop of deletes).
function tx<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (os: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const os = t.objectStore(store);
        const out = fn(os);
        t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : (out as T));
        t.onerror = () => reject(t.error);
      }),
  );
}

function allValues<T>(store: string): Promise<T[]> {
  return openDB().then(
    (db) =>
      new Promise((resolve, reject) => {
        const out: T[] = [];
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

export async function putMyEvent(event: ChirpEvent) {
  await tx("mine", "readwrite", (os) => os.put(event, event.id));
}

export async function getMyEventsSince(ts: number) {
  const all = await allValues<ChirpEvent>("mine");
  return all.filter((e) => e.ts > ts).sort((a, b) => a.ts - b.ts);
}

export async function putSeen(event: ChirpEvent) {
  await tx("seen", "readwrite", (os) => os.put(event, event.id));
  const all = await allValues<ChirpEvent>("seen");
  if (all.length > SEEN_CAP) {
    const oldest = all.sort((a, b) => a.ts - b.ts).slice(0, all.length - SEEN_CAP);
    await tx("seen", "readwrite", (os) => {
      for (const e of oldest) os.delete(e.id);
    });
  }
}

export async function getSeen({ limit = 200 } = {}) {
  const all = await allValues<ChirpEvent>("seen");
  return all.sort((a, b) => b.ts - a.ts).slice(0, limit);
}

// Media blobs, keyed by content hash. Served on `mreq`; cached on receipt.
export async function putMedia(hash: string, rec: MediaRec) {
  await tx("media", "readwrite", (os) => os.put(rec, hash));
}

export async function getMedia(hash: string): Promise<MediaRec | null> {
  return (await tx<MediaRec | undefined>("media", "readonly", (os) => os.get(hash))) || null;
}

export async function hasMedia(hash: string) {
  return (await getMedia(hash)) != null;
}

// --- Relay aggregated store -------------------------------------------------
// Persist a verified event into the relay aggregate. Returns the number of
// events evicted to stay under RELAY_CAP (so the caller can log it).
export async function putRelayEvent(event: ChirpEvent) {
  await tx("relay", "readwrite", (os) => os.put(event, event.id));
  const all = await allValues<ChirpEvent>("relay");
  if (all.length <= RELAY_CAP) return 0;
  const oldest = all.sort((a, b) => a.ts - b.ts).slice(0, all.length - RELAY_CAP);
  await tx("relay", "readwrite", (os) => {
    for (const e of oldest) os.delete(e.id);
  });
  return oldest.length;
}

// Events authored by `author` newer than `sinceTs`, oldest-first — the relay
// answer to a follower's feedReq for an offline author.
export async function getRelayEventsByAuthorSince(
  author: string,
  sinceTs: number,
  { limit = 500 } = {},
) {
  const all = await allValues<ChirpEvent>("relay");
  return all
    .filter((e) => e.author === author && e.ts > sinceTs)
    .sort((a, b) => a.ts - b.ts)
    .slice(0, limit);
}

// Every relay event (for targeted re-push computation). Newest-first.
export async function getAllRelayEvents() {
  const all = await allValues<ChirpEvent>("relay");
  return all.sort((a, b) => b.ts - a.ts);
}

// Global search: top-level relay-cached posts matching `query` (text substring
// or exact #hashtag, via the shared matchesQuery), newest-first and capped.
// Only meaningful when relay mode is on (the aggregate store is otherwise
// empty) — this is what a serving relay answers a peer's search with.
export async function searchRelay(query: string, { limit = 100 } = {}) {
  const all = await allValues<ChirpEvent>("relay");
  return all
    .filter((e: ChirpEvent) => matchesQuery(e, query))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, limit);
}

export async function getRelayStats() {
  const all = await allValues<ChirpEvent>("relay");
  const authors = new Set(all.map((e) => e.author));
  const media = await allValues<RelayMediaRec>("rmedia");
  return { events: all.length, authors: authors.size, media: media.length };
}

export async function clearRelay() {
  await tx("relay", "readwrite", (os) => os.clear());
  await tx("rmedia", "readwrite", (os) => os.clear());
}

// Relay media cache, keyed by content hash. `rec` carries { blob, mime, w, h,
// cachedAt } — cachedAt drives oldest-first eviction (the store stays pure of
// the wall-clock; net.js stamps it via time.js now()).
export async function putRelayMedia(hash: string, rec: RelayMediaRec) {
  await tx("rmedia", "readwrite", (os) => os.put(rec, hash));
  // Collect (key, cachedAt) pairs so eviction can delete by key.
  const entries = await openDB().then(
    (db) =>
      new Promise<{ key: IDBValidKey; cachedAt: number }[]>((resolve, reject) => {
        const out: { key: IDBValidKey; cachedAt: number }[] = [];
        const r = db.transaction("rmedia", "readonly").objectStore("rmedia").openCursor();
        r.onsuccess = () => {
          const c = r.result;
          if (!c) return resolve(out);
          out.push({ key: c.key, cachedAt: (c.value && c.value.cachedAt) || 0 });
          c.continue();
        };
        r.onerror = () => reject(r.error);
      }),
  );
  if (entries.length <= RELAY_MEDIA_CAP) return 0;
  const oldest = entries
    .sort((a, b) => a.cachedAt - b.cachedAt)
    .slice(0, entries.length - RELAY_MEDIA_CAP);
  await tx("rmedia", "readwrite", (os) => {
    for (const e of oldest) os.delete(e.key);
  });
  return oldest.length;
}

export async function getRelayMedia(hash: string): Promise<RelayMediaRec | null> {
  return (await tx<RelayMediaRec | undefined>("rmedia", "readonly", (os) => os.get(hash))) || null;
}

// --- Profiles ---------------------------------------------------------------
// Persist a verified "profile" event as the author's current metadata, but
// only if it's newer than what we already hold (latest-wins by ts — an old
// profile arriving late on backfill must not clobber a fresher one). Returns
// true if it was stored. Keyed by author pubkey so there's one row per author.
export async function putProfile(event: ProfileEvent) {
  if (!event || typeof event.author !== "string") return false;
  const existing = await tx<ProfileEvent | undefined>("profiles", "readonly", (os) =>
    os.get(event.author),
  );
  if (existing && typeof existing.ts === "number" && existing.ts >= event.ts) return false;
  await tx("profiles", "readwrite", (os) => os.put(event, event.author));
  return true;
}

export async function getProfile(pubkey: string): Promise<ProfileEvent | null> {
  return (
    (await tx<ProfileEvent | undefined>("profiles", "readonly", (os) => os.get(pubkey))) || null
  );
}

export async function getAllProfiles() {
  return await allValues<ProfileEvent>("profiles");
}

// Relay mode toggle, persisted so a relay resumes serving after reload.
export async function getRelayEnabled() {
  return (
    (await tx<boolean | undefined>("meta", "readonly", (os) => os.get("relayEnabled"))) === true
  );
}

export async function setRelayEnabled(on: boolean) {
  await tx("meta", "readwrite", (os) => os.put(on === true, "relayEnabled"));
}

// Small key/value meta (e.g. the notifications last-read watermark).
export async function getLastReadTs() {
  const v = await tx<number | undefined>("meta", "readonly", (os) => os.get("notifLastRead"));
  return typeof v === "number" ? v : 0;
}

export async function setLastReadTs(ts: number) {
  await tx("meta", "readwrite", (os) => os.put(ts, "notifLastRead"));
}
