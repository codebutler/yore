import { programDatabase } from "../../../sdk/system/database.ts";

// apps/chirp/service/store.ts
// Chirp's durable storage: the `chirp` program database (every host), with:
//   `mine`    — events YOU authored, keyed by event id. Served on feedReq so
//               followers can backfill your timeline.
//   `seen`    — a bounded cache of every event you've received (yours +
//               others'), keyed by id, so the Firehose/Following feeds
//               survive reload and render instantly offline. Capped at
//               SEEN_CAP, evicting the oldest by ts when full.
//   `media`   — media blobs keyed by content hash, kept as bytes (a Blob is
//               not storable on every host).
//   `profiles`— the latest signed "profile" metadata event per author, keyed
//               by author pubkey (latest-wins by ts). Drives avatars/bio/links;
//               survives reload so a profile renders instantly offline.
//   `meta`    — small key/value flags (notifications watermark).
// Independent of the net-web database; nothing shared.

import type { ChirpEvent, ProfileEvent } from "../store.ts";

export const SEEN_CAP = 1000;

export interface MediaRec {
  blob: Blob;
  mime: string;
  w?: number;
  h?: number;
}

/** A media row as stored: the blob's bytes. */
interface StoredMedia {
  blob: Uint8Array;
  mime: string;
  w?: number;
  h?: number;
}

const db = programDatabase("chirp");

async function allValues<T>(store: "mine" | "seen" | "profiles"): Promise<T[]> {
  return (await db.entries<T>(store)).map(([, value]) => value);
}

export async function putMyEvent(event: ChirpEvent) {
  await db.put("mine", event.id, event);
}

export async function getMyEventsSince(ts: number) {
  const all = await allValues<ChirpEvent>("mine");
  return all.filter((e) => e.ts > ts).sort((a, b) => a.ts - b.ts);
}

export async function putSeen(event: ChirpEvent) {
  await db.transaction(["seen"], "readwrite", async (tx) => {
    await tx.put("seen", event.id, event);
    const all = (await tx.entries<ChirpEvent>("seen")).map(([, e]) => e);
    if (all.length <= SEEN_CAP) return;
    const oldest = all.sort((a, b) => a.ts - b.ts).slice(0, all.length - SEEN_CAP);
    for (const e of oldest) await tx.delete("seen", e.id);
  });
}

export async function getSeen({ limit = 200 } = {}) {
  const all = await allValues<ChirpEvent>("seen");
  return all.sort((a, b) => b.ts - a.ts).slice(0, limit);
}

// Media blobs, keyed by content hash. Served on `mreq`; cached on receipt.
export async function putMedia(hash: string, rec: MediaRec) {
  const stored: StoredMedia = { ...rec, blob: new Uint8Array(await rec.blob.arrayBuffer()) };
  await db.put("media", hash, stored);
}

export async function getMedia(hash: string): Promise<MediaRec | null> {
  const stored = await db.get<StoredMedia>("media", hash);
  if (!stored) return null;
  return { ...stored, blob: new Blob([stored.blob.slice()], { type: stored.mime }) };
}

export async function hasMedia(hash: string) {
  return (await db.get("media", hash)) != null;
}

// --- Profiles ---------------------------------------------------------------
// Persist a verified "profile" event as the author's current metadata, but
// only if it's newer than what we already hold (latest-wins by ts — an old
// profile arriving late on backfill must not clobber a fresher one). Returns
// true if it was stored. Keyed by author pubkey so there's one row per author.
export async function putProfile(event: ProfileEvent | null | undefined) {
  if (!event || typeof event.author !== "string") return false;
  return db.transaction(["profiles"], "readwrite", async (tx) => {
    const existing = await tx.get<ProfileEvent>("profiles", event.author);
    if (existing && typeof existing.ts === "number" && existing.ts >= event.ts) return false;
    await tx.put("profiles", event.author, event);
    return true;
  });
}

export async function getAllProfiles() {
  return await allValues<ProfileEvent>("profiles");
}

// Small key/value meta (e.g. the notifications last-read watermark).
export async function getLastReadTs() {
  const v = await db.get<number>("meta", "notifLastRead");
  return typeof v === "number" ? v : 0;
}

export async function setLastReadTs(ts: number) {
  await db.put("meta", "notifLastRead", ts);
}
