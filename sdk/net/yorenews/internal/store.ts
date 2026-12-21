// YoreNews's durable storage. Posts, read marks and small flags live in the
// `beacon` program database (every host); the feeds a user follows are a
// JSON file in Beacon's data folder (who you follow is local, never
// broadcast). Both keep the names native Beacon used, so a user's posts,
// read marks and subscriptions carry over. The reader core (reader.ts) sees
// them only through `NewsStorage`, so its tests run on `memoryStorage()`.
//
//   `mine` — posts YOU authored, by event id: what a follower's backfill
//            (freq) is answered with.
//   `seen` — a bounded cache of every post received (yours and the feeds
//            you follow), so the reader survives a reload and shows posts
//            offline. Capped at SEEN_CAP, the oldest by ts evicted first.
//   `read` — the ids of the posts marked read.
//   `meta` — one-shot flags (the built-in blog's seeding).

import type { ProgramDatabase } from "../../../system/database.ts";
import type { JsonValue } from "../../../std/json-value.ts";

export const SEEN_CAP = 2000;

/** A post as YoreNews keeps it: a signed YoreNet post (`v`, `kind`, `sig`)
 *  or an RSS item (`format`, `baseUrl`, `link`). `author` is its feed's id:
 *  a peer's 64-hex pubkey, or an RSS feed's URL. */
export interface StoredPost {
  readonly id: string;
  readonly author: string;
  readonly ts: number;
  readonly title?: string;
  readonly body?: string;
  readonly v?: number;
  readonly kind?: string;
  readonly sig?: string;
  /** "html" for RSS items (rendered), absent or "md" for Markdown. */
  readonly format?: "md" | "html";
  /** Where relative Markdown links and images resolve. */
  readonly baseUrl?: string;
  /** The RSS item's own link. */
  readonly link?: string;
}

/** A followed feed: a peer (its pubkey) or an RSS feed (its URL). */
export interface StoredFeed {
  readonly id: string;
  readonly kind: "peer" | "rss";
  readonly title: string;
  readonly addedAt: number;
}

/** Everything the reader core reads and writes, on any backing. */
export interface NewsStorage {
  /** The newest `limit` cached posts, newest first. */
  seen(limit: number): Promise<StoredPost[]>;
  /** Caches posts in one transaction, then trims to SEEN_CAP. */
  putSeen(posts: readonly StoredPost[]): Promise<void>;
  /** Your own posts newer than `ts`, oldest first. */
  mine(ts: number): Promise<StoredPost[]>;
  putMine(post: StoredPost): Promise<void>;
  /** Removes one of your posts from every store. */
  deleteMine(id: string): Promise<void>;
  readIds(): Promise<Set<string>>;
  setRead(ids: readonly string[], read: boolean): Promise<void>;
  meta(key: string): Promise<JsonValue | null>;
  setMeta(key: string, value: JsonValue): Promise<void>;
  feeds(): Promise<StoredFeed[]>;
  saveFeeds(feeds: readonly StoredFeed[]): Promise<void>;
}

/** Where the followed feeds are kept as JSON text. */
export interface FeedsFile {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
}

type Store = "mine" | "seen" | "read" | "meta";

function isPost(value: unknown): value is StoredPost {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" && typeof v.author === "string" && typeof v.ts === "number";
}

/** A feeds-file row; old rows kept the peer's pubkey under `pubkey`. */
export function parseFeeds(text: string | null): StoredFeed[] {
  if (!text) return [];
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: StoredFeed[] = [];
  for (const row of list as unknown[]) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id =
      typeof r.id === "string" && r.id ? r.id : typeof r.pubkey === "string" ? r.pubkey : "";
    if (!id) continue;
    out.push({
      id,
      kind: r.kind === "rss" ? "rss" : "peer",
      title: typeof r.title === "string" ? r.title : "",
      addedAt: typeof r.addedAt === "number" ? r.addedAt : 0,
    });
  }
  return out;
}

/** Storage over a program database and a feeds file. */
export function databaseStorage(db: ProgramDatabase<Store>, file: FeedsFile): NewsStorage {
  const all = async (store: "mine" | "seen") =>
    (await db.entries<unknown>(store)).map(([, v]) => v).filter(isPost);
  return {
    async seen(limit) {
      return (await all("seen")).sort((a, b) => b.ts - a.ts).slice(0, limit);
    },
    async putSeen(posts) {
      if (!posts.length) return;
      await db.transaction(["seen"], "readwrite", async (tx) => {
        for (const post of posts) await tx.put("seen", post.id, post);
        const cached = (await tx.entries<unknown>("seen")).map(([, v]) => v).filter(isPost);
        if (cached.length <= SEEN_CAP) return;
        const oldest = cached.sort((a, b) => a.ts - b.ts).slice(0, cached.length - SEEN_CAP);
        for (const post of oldest) await tx.delete("seen", post.id);
      });
    },
    async mine(ts) {
      return (await all("mine")).filter((p) => p.ts > ts).sort((a, b) => a.ts - b.ts);
    },
    async putMine(post) {
      await db.put("mine", post.id, post);
    },
    async deleteMine(id) {
      await db.transaction(["mine", "seen", "read"], "readwrite", async (tx) => {
        await tx.delete("mine", id);
        await tx.delete("seen", id);
        await tx.delete("read", id);
      });
    },
    async readIds() {
      return new Set((await db.entries("read")).map(([key]) => key));
    },
    async setRead(ids, read) {
      if (!ids.length) return;
      await db.transaction(["read"], "readwrite", async (tx) => {
        for (const id of ids) {
          if (read) await tx.put("read", id, 1);
          else await tx.delete("read", id);
        }
      });
    },
    async meta(key) {
      return (await db.get<JsonValue>("meta", key)) ?? null;
    },
    async setMeta(key, value) {
      await db.put("meta", key, value);
    },
    async feeds() {
      return parseFeeds(await file.read());
    },
    async saveFeeds(feeds) {
      await file.write(JSON.stringify(feeds));
    },
  };
}

/** Storage held in memory: tests, and a host with nothing durable. */
export function memoryStorage(): NewsStorage {
  const stores = new Map<Store, Map<string, unknown>>(
    (["mine", "seen", "read", "meta"] as const).map((s) => [s, new Map()]),
  );
  const store = (name: Store) => stores.get(name) ?? new Map<string, unknown>();
  let feedsText: string | null = null;
  const done = (): Promise<void> => Promise.resolve();
  const get = <T>(s: Store, key: string): Promise<T | null> =>
    Promise.resolve((store(s).get(key) as T | undefined) ?? null);
  const put = (s: Store, key: string, value: unknown): Promise<void> => {
    store(s).set(key, structuredClone(value));
    return done();
  };
  const remove = (s: Store, key: string): Promise<void> => {
    store(s).delete(key);
    return done();
  };
  const entries = <T>(s: Store, prefix?: string): Promise<Array<[string, T]>> =>
    Promise.resolve(
      [...store(s).entries()]
        .filter(([k]) => !prefix || k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) as Array<[string, T]>,
    );
  const db: ProgramDatabase<Store> = {
    transaction: (_stores, _mode, operation) =>
      operation({
        get,
        put,
        delete: remove,
        clear: (s) => {
          store(s).clear();
          return done();
        },
        entries,
      }),
    get,
    put,
    delete: remove,
    entries,
  };
  return databaseStorage(db, {
    read: () => Promise.resolve(feedsText),
    write: (text) => {
      feedsText = text;
      return done();
    },
  });
}
