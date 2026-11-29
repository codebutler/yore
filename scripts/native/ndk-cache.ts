import { promiseFrom } from "../../sdk/std/promise.ts";
import { Database } from "bun:sqlite";
import { chmodSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { NDKEvent } from "../../vendor/ndk/ndk.mjs";
import type { NdkCacheStore } from "../../sdk/system/nostr/internal/ndk-cache-transfer.ts";

interface RawEvent {
  readonly id?: string;
  readonly pubkey: string;
  readonly kind: number;
  readonly created_at: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
  readonly sig?: string;
}

interface EventLike extends RawEvent {
  readonly id: string;
  tagId(): string;
  serialize(includeSig: boolean, includeId: boolean): string;
  rawEvent(): RawEvent;
  on?(event: string, listener: (relay: { url: string }) => void): void;
  off?(event: string, listener: (relay: { url: string }) => void): void;
}

interface Filter {
  readonly ids?: readonly string[];
  readonly authors?: readonly string[];
  readonly kinds?: readonly number[];
  readonly since?: number;
  readonly until?: number;
  readonly limit?: number;
  readonly [tag: `#${string}`]: readonly string[] | undefined;
}

interface Subscription {
  readonly filters: readonly Filter[];
  readonly pool?: { getRelay(url: string, create: boolean): unknown };
  eventReceived(event: unknown, relay: unknown, fromCache: boolean): void;
}

// Dexie's event cache warms at most 50,000 entries. Keep the same ceiling on
// one native query even when the transferred SQLite table is much larger.
const MAX_QUERY_EVENTS = 50_000;

function fromSerialized(value: string): RawEvent {
  const parts: unknown = JSON.parse(value);
  if (
    !Array.isArray(parts) ||
    parts[0] !== 0 ||
    typeof parts[1] !== "string" ||
    typeof parts[2] !== "number" ||
    typeof parts[3] !== "number" ||
    !Array.isArray(parts[4]) ||
    typeof parts[5] !== "string"
  )
    throw new TypeError("Invalid staged NDK event");
  const event: RawEvent = {
    pubkey: parts[1],
    created_at: parts[2],
    kind: parts[3],
    tags: parts[4] as string[][],
    content: parts[5],
    ...(typeof parts[6] === "string" && parts[6].length === 64 ? { id: parts[6] } : {}),
    ...(typeof parts[6] === "string" && parts[6].length === 128 ? { sig: parts[6] } : {}),
    ...(typeof parts[7] === "string" && parts[7].length === 64 ? { id: parts[7] } : {}),
    ...(typeof parts[7] === "string" && parts[7].length === 128 ? { sig: parts[7] } : {}),
  };
  return event;
}

function matches(filter: Filter, event: RawEvent): boolean {
  if (filter.ids && (!event.id || !filter.ids.includes(event.id))) return false;
  if (filter.authors && !filter.authors.includes(event.pubkey)) return false;
  if (filter.kinds && !filter.kinds.includes(event.kind)) return false;
  if (filter.since !== undefined && event.created_at < filter.since) return false;
  if (filter.until !== undefined && event.created_at > filter.until) return false;
  for (const [name, expected] of Object.entries(filter)) {
    if (!name.startsWith("#") || !expected) continue;
    if (!Array.isArray(expected) || !expected.every((part: unknown) => typeof part === "string"))
      return false;
    const strings: readonly string[] = expected;
    const tag = name.slice(1);
    const values = tag === "t" ? strings.map((part) => part.toLowerCase()) : strings;
    if (
      !event.tags.some(
        (parts) =>
          parts[0] === tag &&
          !!parts[1] &&
          values.includes(tag === "t" ? parts[1].toLowerCase() : parts[1]),
      )
    )
      return false;
  }
  return true;
}

/** NDK's SQLite cache on Bun. The browser transfer writes this same table.
 * `locking=false` keeps relay queries live while cached events are delivered. */
export class NativeNdkCache {
  readonly locking = false;
  readonly ready = true;
  readonly #db: Database;
  readonly #pendingListeners = new Map<string, () => void>();

  constructor(profile: string) {
    const path = join(profile, "yore-ndk-cache.sqlite3");
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) throw new TypeError("NDK cache must be a regular file");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.#db = new Database(path, { create: true });
    chmodSync(path, 0o600);
    this.#db.run(`CREATE TABLE IF NOT EXISTS cache_record (
      store TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY(store, key))`);
    this.#db.run(`CREATE INDEX IF NOT EXISTS cache_event_created
      ON cache_record(json_extract(value, '$.createdAt') DESC)
      WHERE store='events'`);
  }

  close(): void {
    for (const release of this.#pendingListeners.values()) release();
    this.#pendingListeners.clear();
    this.#db.close();
  }

  #get(
    store: NdkCacheStore,
    key: string | readonly [string, string],
  ): Record<string, unknown> | null {
    const row = this.#db
      .query<{ value: string }, [string, string]>(
        "SELECT value FROM cache_record WHERE store=? AND key=?",
      )
      .get(store, JSON.stringify(key));
    return row ? (JSON.parse(row.value) as Record<string, unknown>) : null;
  }

  #put(
    store: NdkCacheStore,
    key: string | readonly [string, string],
    value: Record<string, unknown>,
  ): void {
    this.#db
      .query("INSERT OR REPLACE INTO cache_record(store, key, value) VALUES (?, ?, ?)")
      .run(store, JSON.stringify(key), JSON.stringify(value));
  }

  #delete(store: NdkCacheStore, key: string | readonly [string, string]): void {
    this.#db
      .query("DELETE FROM cache_record WHERE store=? AND key=?")
      .run(store, JSON.stringify(key));
  }

  *#rows(store: NdkCacheStore, newestFirst = false): Generator<Record<string, unknown>> {
    const sql =
      newestFirst && store === "events"
        ? "SELECT value FROM cache_record WHERE store=? ORDER BY json_extract(value, '$.createdAt') DESC"
        : "SELECT value FROM cache_record WHERE store=?";
    for (const row of this.#db.query<{ value: string }, [string]>(sql).iterate(store))
      yield JSON.parse(row.value) as Record<string, unknown>;
  }

  query(subscription: Subscription): Promise<[]> {
    return promiseFrom(() => {
      const sent = new Set<string>();
      for (const filter of subscription.filters) {
        const found: { raw: RawEvent; relay?: string }[] = [];
        const limit = Math.min(
          Math.max(0, Math.floor(filter.limit ?? MAX_QUERY_EVENTS)),
          MAX_QUERY_EVENTS,
        );
        if (limit === 0) continue;
        for (const row of this.#rows("events", true)) {
          if (typeof row.event !== "string") continue;
          const raw = fromSerialized(row.event);
          if (!matches(filter, raw)) continue;
          found.push({ raw, ...(typeof row.relay === "string" ? { relay: row.relay } : {}) });
          if (found.length >= limit) break;
        }
        for (const item of found) {
          const event = new NDKEvent(undefined, item.raw);
          const key = event.id;
          if (sent.has(key)) continue;
          sent.add(key);
          const relay = item.relay ? subscription.pool?.getRelay(item.relay, false) : undefined;
          subscription.eventReceived(event, relay, true);
        }
      }
      return [];
    });
  }

  setEvent(event: EventLike, _filters: readonly Filter[], relay?: { url: string }): Promise<void> {
    return promiseFrom(() => {
      if (event.kind === 0) {
        try {
          const value: unknown = JSON.parse(event.content);
          if (value && typeof value === "object" && !Array.isArray(value)) {
            const profile = value as Record<string, unknown>;
            this.saveProfile(event.pubkey, {
              ...profile,
              ...(typeof profile.display_name === "string"
                ? { displayName: profile.display_name }
                : {}),
              ...(typeof profile.picture === "string" || typeof profile.image === "string"
                ? {
                    picture: profile.picture ?? profile.image,
                    image: profile.picture ?? profile.image,
                  }
                : {}),
              profileEvent: JSON.stringify(event.rawEvent()),
              created_at: event.created_at,
            });
          }
        } catch {
          // An invalid metadata event remains an event; it is not a profile.
        }
      }
      const previous = this.#get("events", event.tagId());
      if (typeof previous?.createdAt === "number" && previous.createdAt > event.created_at) return;
      this.#put("events", event.tagId(), {
        id: event.tagId(),
        pubkey: event.pubkey,
        kind: event.kind,
        createdAt: event.created_at,
        ...(relay ? { relay: relay.url } : {}),
        event: event.serialize(false, true),
      });
      if (relay) this.setEventDup(event, relay);
    });
  }

  setEventDup(event: EventLike, relay: { url: string }): void {
    this.#put("eventRelays", [event.id, relay.url], {
      eventId: event.id,
      relayUrl: relay.url,
      seenAt: Date.now(),
    });
  }

  deleteEventIds(ids: readonly string[]): Promise<void> {
    return promiseFrom(() => {
      for (const id of ids) this.#delete("events", id);
    });
  }

  getUnpublishedEvents(): Promise<{ event: unknown; relays: string[]; lastTryAt?: number }[]> {
    return promiseFrom(() => {
      const result: { event: unknown; relays: string[]; lastTryAt?: number }[] = [];
      for (const row of this.#rows("unpublishedEvents")) {
        if (!row.event || typeof row.event !== "object" || Array.isArray(row.event)) continue;
        result.push({
          event: new NDKEvent(undefined, row.event),
          relays:
            row.relays && typeof row.relays === "object" && !Array.isArray(row.relays)
              ? Object.keys(row.relays)
              : [],
          ...(typeof row.lastTryAt === "number" ? { lastTryAt: row.lastTryAt } : {}),
        });
      }
      return result;
    });
  }

  addUnpublishedEvent(event: EventLike, relayUrls: readonly string[]): void {
    this.#pendingListeners.get(event.id)?.();
    const relays = Object.fromEntries(relayUrls.map((url) => [url, false]));
    this.#put("unpublishedEvents", event.id, { id: event.id, event: event.rawEvent(), relays });
    void this.setEvent(event, []);
    const published = (relay: { url: string }) => {
      const row = this.#get("unpublishedEvents", event.id);
      if (!row || !row.relays || typeof row.relays !== "object" || Array.isArray(row.relays))
        return;
      const statuses = row.relays as Record<string, boolean>;
      if (!(relay.url in statuses)) return;
      statuses[relay.url] = true;
      if (
        Object.values(statuses).filter(Boolean).length >= 2 ||
        Object.values(statuses).every(Boolean)
      ) {
        this.#delete("unpublishedEvents", event.id);
        this.#pendingListeners.get(event.id)?.();
        this.#pendingListeners.delete(event.id);
      } else this.#put("unpublishedEvents", event.id, row);
    };
    event.on?.("published", published);
    this.#pendingListeners.set(event.id, () => event.off?.("published", published));
  }

  discardUnpublishedEvent(id: string): Promise<void> {
    return promiseFrom(() => {
      this.#pendingListeners.get(id)?.();
      this.#pendingListeners.delete(id);
      this.#delete("unpublishedEvents", id);
    });
  }

  getDecryptedEvent(wrapperId: string): Promise<unknown> {
    return promiseFrom(() => {
      const row = this.#get("decryptedEvents", wrapperId);
      if (!row || typeof row.event !== "string") return null;
      return new NDKEvent(undefined, JSON.parse(row.event));
    });
  }

  addDecryptedEvent(wrapperId: string, event: EventLike): Promise<void> {
    return promiseFrom(() => {
      this.#put("decryptedEvents", wrapperId, {
        id: wrapperId,
        event: JSON.stringify(event.rawEvent()),
      });
    });
  }

  fetchProfile(pubkey: string): Promise<Record<string, unknown> | null> {
    return promiseFrom(() => {
      return this.#get("profiles", pubkey);
    });
  }

  fetchProfileSync(pubkey: string): Record<string, unknown> | null {
    return this.#get("profiles", pubkey);
  }

  getAllProfilesSync(): Map<string, Record<string, unknown>> {
    return new Map(
      [...this.#rows("profiles")]
        .filter(
          (row): row is Record<string, unknown> & { pubkey: string } =>
            typeof row.pubkey === "string",
        )
        .map((row) => [row.pubkey, row]),
    );
  }

  getProfiles(
    filter:
      | ((pubkey: string, profile: Record<string, unknown>) => boolean)
      | { field?: string; fields?: string[]; contains: string },
  ): Promise<Map<string, Record<string, unknown>>> {
    return promiseFrom(() => {
      const found = new Map<string, Record<string, unknown>>();
      for (const row of this.#rows("profiles")) {
        if (typeof row.pubkey !== "string") continue;
        const matches =
          typeof filter === "function"
            ? filter(row.pubkey, row)
            : (
                filter.fields ?? (filter.field ? [filter.field] : ["name", "displayName", "nip05"])
              ).some(
                (field) =>
                  typeof row[field] === "string" &&
                  row[field].toLowerCase().includes(filter.contains.toLowerCase()),
              );
        if (matches) found.set(row.pubkey, row);
      }
      return found;
    });
  }

  saveProfile(pubkey: string, profile: Record<string, unknown>): void {
    const previous = this.#get("profiles", pubkey);
    if (
      typeof previous?.created_at === "number" &&
      typeof profile.created_at === "number" &&
      previous.created_at >= profile.created_at
    )
      return;
    this.#put("profiles", pubkey, { pubkey, ...profile, cachedAt: Math.floor(Date.now() / 1000) });
  }

  loadNip05(nip05: string, maxAgeForMissing = 3600): Promise<unknown> {
    return promiseFrom(() => {
      const row = this.#get("nip05", nip05);
      if (!row) return "missing";
      if (row.profile === null)
        return typeof row.fetchedAt === "number" &&
          row.fetchedAt + maxAgeForMissing * 1000 >= Date.now()
          ? null
          : "missing";
      if (typeof row.profile !== "string") return "missing";
      const profile: unknown = JSON.parse(row.profile);
      return profile;
    });
  }

  saveNip05(nip05: string, profile: unknown): void {
    this.#put("nip05", nip05, {
      nip05,
      profile: profile == null ? null : JSON.stringify(profile),
      fetchedAt: Date.now(),
    });
  }

  loadUsersLNURLDoc(
    pubkey: string,
    maxAgeInSecs = 86400,
    maxAgeForMissing = 3600,
  ): Promise<unknown> {
    return promiseFrom(() => {
      const row = this.#get("lnurl", pubkey);
      if (!row || typeof row.fetchedAt !== "number") return "missing";
      if (row.document === null)
        return row.fetchedAt + maxAgeForMissing * 1000 >= Date.now() ? null : "missing";
      if (row.fetchedAt + maxAgeInSecs * 1000 < Date.now()) return "missing";
      if (typeof row.document !== "string") return "missing";
      const document: unknown = JSON.parse(row.document);
      return document;
    });
  }

  saveUsersLNURLDoc(pubkey: string, document: unknown): void {
    this.#put("lnurl", pubkey, {
      pubkey,
      document: document == null ? null : JSON.stringify(document),
      fetchedAt: Date.now(),
    });
  }

  updateRelayStatus(url: string, info: Record<string, unknown>): void {
    const previous = this.#get("relayStatus", url);
    this.#put("relayStatus", url, {
      ...previous,
      ...info,
      url,
      updatedAt: Date.now(),
      metadata: {
        ...(previous?.metadata as object | undefined),
        ...(info.metadata as object | undefined),
      },
    });
  }

  getRelayStatus(url: string): Record<string, unknown> | undefined {
    return this.#get("relayStatus", url) ?? undefined;
  }
}
