// What the microblog keeps on this desktop: the `chirp` program database
// (the names native Chirp used, so nothing is lost)
//   `mine`     — the user's own notes, all of them, by id;
//   `seen`     — the newest SEEN_CAP events that came in, by id, so a feed
//                shows at once and offline;
//   `profiles` — the newest profile of each author, by public key;
//   `media`    — attachments by content hash, as bytes (a Blob is not
//                storable on every host);
//   `meta`     — the last mention read, and when the follow list was made;
// and five lists as JSON files in Chirp's data folder.

import type { ProgramDatabase } from "../../../system/database.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import type { BlogEvent, BlogProfile } from "./events.ts";

/** How many events that came in are kept. */
export const SEEN_CAP = 1000;

/** Somebody on one of the user's lists, and the name they had then. */
export interface ListMember {
  readonly pubkey: string;
  readonly screenName: string;
}

/** Some authors read together, by name. */
export interface AuthorList {
  readonly id: string;
  readonly name: string;
  readonly members: readonly ListMember[];
}

/** The lists kept as files. */
export type ListFile = "follows" | "blocks" | "mutes" | "lists" | "bookmarks";

export interface StoredMedia {
  readonly blob: Uint8Array;
  readonly mime: string;
  readonly w?: number;
  readonly h?: number;
}

export type BlogStore = "mine" | "seen" | "profiles" | "media" | "meta";

/** Everything the microblog core keeps. */
export interface BlogStorage {
  seen(limit: number): Promise<BlogEvent[]>;
  mine(): Promise<BlogEvent[]>;
  /** Keeps events that came in, and in `mine` those by `me`. */
  put(events: readonly BlogEvent[], me: string): Promise<void>;
  remove(ids: readonly string[]): Promise<void>;
  profiles(): Promise<BlogProfile[]>;
  putProfiles(profiles: readonly BlogProfile[]): Promise<void>;
  media(hash: string): Promise<StoredMedia | null>;
  putMedia(hash: string, media: StoredMedia): Promise<void>;
  meta(key: string): Promise<number>;
  setMeta(key: string, value: number): Promise<void>;
  people(list: "follows" | "blocks" | "mutes"): Promise<ListMember[]>;
  lists(): Promise<AuthorList[]>;
  bookmarks(): Promise<string[]>;
  saveList(list: ListFile, value: readonly (ListMember | AuthorList | string)[]): Promise<void>;
}

/** Where the list files are kept. */
export interface ListFiles {
  read(list: ListFile): Promise<string | null>;
  write(list: ListFile, text: string): Promise<void>;
}

const HEX64 = /^[0-9a-f]{64}$/i;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseArray(text: string | null): unknown[] {
  if (!text) return [];
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function members(rows: readonly unknown[]): ListMember[] {
  const out = new Map<string, ListMember>();
  for (const row of rows) {
    const r = record(row);
    if (typeof r?.pubkey !== "string" || !HEX64.test(r.pubkey)) continue;
    const screenName = typeof r.screenName === "string" ? r.screenName : "";
    out.set(r.pubkey, { pubkey: r.pubkey, screenName });
  }
  return [...out.values()];
}

const KINDS = new Set(["post", "repost", "like", "reaction"]);

function isEvent(value: unknown): value is BlogEvent {
  const v = record(value);
  return (
    typeof v?.id === "string" &&
    typeof v.author === "string" &&
    typeof v.ts === "number" &&
    typeof v.kind === "string" &&
    KINDS.has(v.kind) &&
    (v.text === undefined || typeof v.text === "string")
  );
}

function isProfile(value: unknown): value is BlogProfile {
  const v = record(value);
  return typeof v?.author === "string" && typeof v.ts === "number";
}

/** Storage over a program database and the list files. */
export function databaseStorage(db: ProgramDatabase<BlogStore>, files: ListFiles): BlogStorage {
  return {
    async seen(limit) {
      const all = (await db.entries<unknown>("seen")).map(([, v]) => v).filter(isEvent);
      return all.sort((a, b) => b.ts - a.ts).slice(0, limit);
    },
    async mine() {
      return (await db.entries<unknown>("mine")).map(([, v]) => v).filter(isEvent);
    },
    async put(events, me) {
      if (!events.length) return;
      await db.transaction(["mine", "seen"], "readwrite", async (tx) => {
        for (const event of events) {
          await tx.put("seen", event.id, event);
          if (event.author === me) await tx.put("mine", event.id, event);
        }
        const kept = (await tx.entries<unknown>("seen")).map(([, v]) => v).filter(isEvent);
        if (kept.length <= SEEN_CAP) return;
        const oldest = kept.sort((a, b) => a.ts - b.ts).slice(0, kept.length - SEEN_CAP);
        for (const event of oldest) await tx.delete("seen", event.id);
      });
    },
    async remove(ids) {
      if (!ids.length) return;
      await db.transaction(["mine", "seen"], "readwrite", async (tx) => {
        for (const id of ids) {
          await tx.delete("mine", id);
          await tx.delete("seen", id);
        }
      });
    },
    async profiles() {
      return (await db.entries<unknown>("profiles")).map(([, v]) => v).filter(isProfile);
    },
    async putProfiles(profiles) {
      if (!profiles.length) return;
      await db.transaction(["profiles"], "readwrite", async (tx) => {
        for (const profile of profiles) await tx.put("profiles", profile.author, profile);
      });
    },
    async media(hash) {
      return (await db.get<StoredMedia>("media", hash)) ?? null;
    },
    async putMedia(hash, media) {
      await db.put("media", hash, media);
    },
    async meta(key) {
      const value = await db.get<JsonValue>("meta", key);
      return typeof value === "number" ? value : 0;
    },
    async setMeta(key, value) {
      await db.put("meta", key, value);
    },
    async people(list) {
      return members(parseArray(await files.read(list)));
    },
    async lists() {
      return parseArray(await files.read("lists")).flatMap((row): AuthorList[] => {
        const r = record(row);
        if (typeof r?.id !== "string") return [];
        return [
          {
            id: r.id,
            name: typeof r.name === "string" ? r.name : "Untitled",
            members: Array.isArray(r.members) ? members(r.members) : [],
          },
        ];
      });
    },
    async bookmarks() {
      const ids = parseArray(await files.read("bookmarks"));
      return ids.filter((id): id is string => typeof id === "string");
    },
    async saveList(list, value) {
      await files.write(list, JSON.stringify(value));
    },
  };
}
