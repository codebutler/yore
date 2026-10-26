import { programDatabase } from "../../../sdk/system/database.ts";

// apps/beacon/service/store.ts
// Beacon's durable storage: the `beacon` program database (every host), with:
//   `mine` — posts YOU authored, keyed by event id. Served on feedReq so
//            followers can backfill your feed when they reconnect.
//   `seen` — a bounded cache of every post you've received (yours +
//            those you follow), keyed by id, so the reader survives reload
//            and renders instantly offline. Capped at SEEN_CAP, evicting
//            the oldest by ts when full.
//   `read` — per-post read watermark: the set of post ids marked read.
//   `meta` — small key/value (e.g. last-read counters).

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

const db = programDatabase("beacon");

async function allValues(store: "mine" | "seen"): Promise<BeaconEvent[]> {
  return (await db.entries<BeaconEvent>(store)).map(([, event]) => event);
}

export async function putMyEvent(event: BeaconEvent) {
  await db.put("mine", event.id, event);
}

export async function getMyEventsSince(ts: number) {
  const all = await allValues("mine");
  return all.filter((e) => e.ts > ts).sort((a, b) => a.ts - b.ts);
}

export async function putSeen(event: BeaconEvent) {
  await putManySeen([event]);
}

/** Caches many posts in one transaction, trimming to SEEN_CAP once — a
 *  feed's first import is hundreds of items, and a transaction per item
 *  re-read the whole cache each time. */
export async function putManySeen(events: readonly BeaconEvent[]) {
  if (!events.length) return;
  await db.transaction(["seen"], "readwrite", async (tx) => {
    for (const event of events) await tx.put("seen", event.id, event);
    const all = (await tx.entries<BeaconEvent>("seen")).map(([, e]) => e);
    if (all.length <= SEEN_CAP) return;
    const oldest = all.sort((a, b) => a.ts - b.ts).slice(0, all.length - SEEN_CAP);
    for (const e of oldest) await tx.delete("seen", e.id);
  });
}

export async function getSeen({ limit = 500 } = {}) {
  const all = await allValues("seen");
  return all.sort((a, b) => b.ts - a.ts).slice(0, limit);
}

// Read watermark — a set of post ids the user has opened.
export async function getReadIds() {
  return new Set((await db.entries("read")).map(([key]) => key));
}

export async function markRead(id: string) {
  await db.put("read", id, 1);
}

export async function markManyRead(ids: string[]) {
  await db.transaction(["read"], "readwrite", async (tx) => {
    for (const id of ids) await tx.put("read", id, 1);
  });
}

// Clear a post's read flag so it shows as unread again.
export async function markUnread(id: string) {
  await db.delete("read", id);
}

// Small key/value metadata (one-shot flags, counters).
export async function getMeta(key: string): Promise<unknown> {
  return (await db.get("meta", key)) ?? undefined;
}

export async function setMeta(key: string, value: unknown) {
  await db.put("meta", key, value);
}

// Delete one of your own posts everywhere it's stored locally. Note: peers
// who already received the broadcast keep their copy — p2p has no unsend.
export async function deleteMyEvent(id: string) {
  await db.transaction(["mine", "seen", "read"], "readwrite", async (tx) => {
    await tx.delete("mine", id);
    await tx.delete("seen", id);
    await tx.delete("read", id);
  });
}
