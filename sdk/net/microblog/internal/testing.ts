// What the microblog's tests share: storage in memory, and the deps of a
// core over it. Used by core.test.ts and by the Wren test fake
// (sdk/wren/runtime/test-microblog.ts). Not imported by app code.

import type { BlogDeps, BlogRelays, PreparedMedia } from "./core.ts";
import type { AuthorList, BlogStorage, ListFile, ListMember, StoredMedia } from "./store.ts";
import type { BlogEvent, BlogProfile } from "./events.ts";

/** The microblog's storage, in memory. */
export function memoryStorage(): BlogStorage {
  const seen = new Map<string, BlogEvent>();
  const mine = new Map<string, BlogEvent>();
  const profiles = new Map<string, BlogProfile>();
  const media = new Map<string, StoredMedia>();
  const meta = new Map<string, number>();
  const lists = new Map<ListFile, readonly (ListMember | AuthorList | string)[]>();
  const rows = <T>(list: ListFile) =>
    Promise.resolve([...((lists.get(list) ?? []) as readonly T[])]);
  const done = Promise.resolve();
  return {
    seen: (limit) =>
      Promise.resolve([...seen.values()].sort((a, b) => b.ts - a.ts).slice(0, limit)),
    mine: () => Promise.resolve([...mine.values()]),
    put(events, me) {
      for (const event of events) {
        seen.set(event.id, event);
        if (event.author === me) mine.set(event.id, event);
      }
      return done;
    },
    remove(ids) {
      for (const id of ids) {
        seen.delete(id);
        mine.delete(id);
      }
      return done;
    },
    profiles: () => Promise.resolve([...profiles.values()]),
    putProfiles(next) {
      for (const profile of next) profiles.set(profile.author, profile);
      return done;
    },
    media: (hash) => Promise.resolve(media.get(hash) ?? null),
    putMedia(hash, value) {
      media.set(hash, value);
      return done;
    },
    meta: (key) => Promise.resolve(meta.get(key) ?? 0),
    setMeta(key, value) {
      meta.set(key, value);
      return done;
    },
    people: (list) => rows<ListMember>(list),
    lists: () => rows<AuthorList>("lists"),
    bookmarks: () => rows<string>("bookmarks"),
    saveList(list, value) {
      lists.set(list, structuredClone(value));
      return done;
    },
  };
}

export interface TestBlogOptions {
  readonly pubkey: string;
  readonly screenName?: string;
  readonly relays: BlogRelays;
  readonly now: () => number;
  readonly storage?: BlogStorage;
  /** Reads a file to post. */
  readonly prepare?: (path: string) => Promise<PreparedMedia>;
  readonly warn?: (message: string, error: unknown) => void;
}

/** A core's deps with no browser: a picture's source is a name that says what it is. */
export function testBlogDeps(options: TestBlogOptions): BlogDeps {
  return {
    storage: options.storage ?? memoryStorage(),
    relays: options.relays,
    identity: () =>
      Promise.resolve({ pubkey: options.pubkey, screenName: options.screenName ?? "" }),
    setScreenName: () => Promise.resolve(),
    now: options.now,
    realNow: options.now,
    prepare:
      options.prepare ?? ((path) => Promise.reject(new Error(`no file at ${path} in this test`))),
    display: (media) =>
      Promise.resolve(typeof media === "string" ? media : `data:${media.mime};base64,`),
    release: () => {},
    identicon: (pubkey, size) => Promise.resolve(`identicon:${pubkey.slice(0, 8)}@${String(size)}`),
    decode: (text) => {
      const key = /^(?:nostr:)?([0-9a-f]{64})$/i.exec(text)?.[1];
      return key ? { pubkey: key.toLowerCase() } : null;
    },
    soon: (fn) => {
      setTimeout(fn, 0);
    },
    warn: options.warn ?? (() => {}),
  };
}
