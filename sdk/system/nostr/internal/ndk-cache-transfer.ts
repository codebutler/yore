/** Lossless, bounded transfer of NDK's browser Dexie cache. In particular,
 * `unpublishedEvents` and `decryptedEvents` must not be dismissed as a
 * reconstructible relay cache when a browser profile moves to native. */
export const NDK_CACHE_DATABASE = "yore-ndk-cache";
export const NDK_CACHE_STORES = [
  "decryptedEvents",
  "eventRelays",
  "eventTags",
  "events",
  "lnurl",
  "nip05",
  "profiles",
  "relayStatus",
  "unpublishedEvents",
] as const;
export type NdkCacheStore = (typeof NDK_CACHE_STORES)[number];
export type NdkCacheKey = string | readonly [string, string];
export interface NdkCacheRow {
  readonly store: NdkCacheStore;
  readonly key: NdkCacheKey;
  readonly value: Record<string, unknown>;
}
export interface NdkCacheReceipt {
  readonly present: boolean;
  readonly version: number;
  readonly count: number;
  readonly sha256: string;
  readonly stores: Readonly<Record<NdkCacheStore, number>>;
}

const MAX_LINE = 4 * 1024 * 1024;
const MAX_ROWS = 1_000_000;
const encoder = new TextEncoder();
const keyPaths: Readonly<Record<NdkCacheStore, string | readonly [string, string]>> = {
  decryptedEvents: "id",
  eventRelays: ["eventId", "relayUrl"],
  eventTags: "tagValue",
  events: "id",
  lnurl: "pubkey",
  nip05: "nip05",
  profiles: "pubkey",
  relayStatus: "url",
  unpublishedEvents: "id",
};

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0")
  );
}

function portable(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((part) => portable(part, depth + 1));
  if (typeof value !== "object") return false;
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    return false;
  return Object.values(value).every((part) => portable(part, depth + 1));
}

function validRow(value: unknown): asserts value is NdkCacheRow {
  if (!exactKeys(value, ["kind", "store", "key", "value"]) || value.kind !== "row")
    throw new TypeError("Invalid NDK cache transfer row");
  if (!NDK_CACHE_STORES.includes(value.store as NdkCacheStore))
    throw new TypeError("Unknown NDK cache store");
  const store = value.store as NdkCacheStore;
  const keyPath = keyPaths[store];
  const key = value.key;
  const data = value.value;
  if (!portable(data) || !data || typeof data !== "object" || Array.isArray(data))
    throw new TypeError("NDK cache row has a nonportable value");
  const row = data as Record<string, unknown>;
  if (typeof keyPath === "string") {
    if (typeof key !== "string" || !key || row[keyPath] !== key)
      throw new TypeError("NDK cache key differs from its row");
  } else if (
    !Array.isArray(key) ||
    key.length !== 2 ||
    key.some((part) => typeof part !== "string" || !part) ||
    row[keyPath[0]!] !== key[0] ||
    row[keyPath[1]!] !== key[1]
  ) {
    throw new TypeError("NDK cache compound key differs from its row");
  }
}

function counts(): Record<NdkCacheStore, number> {
  return Object.fromEntries(NDK_CACHE_STORES.map((store) => [store, 0])) as Record<
    NdkCacheStore,
    number
  >;
}

async function chain(previous: string, line: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(previous + "\n" + line)),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The caller reads one IndexedDB page at a time. All nine known stores are
 * represented, including empty ones; a changed schema must fail at source. */
export async function* exportNdkCacheTransfer(
  present: boolean,
  version: number,
  rows: AsyncIterable<NdkCacheRow>,
): AsyncGenerator<Uint8Array> {
  if (
    typeof present !== "boolean" ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    present !== version > 0
  )
    throw new TypeError("Invalid NDK cache database version");
  const head = JSON.stringify({ kind: "head", schema: 1, present, version });
  yield encoder.encode(head + "\n");
  let digest = await chain("", head);
  let count = 0;
  let storeIndex = 0;
  const stores = counts();
  const seen = new Set<string>();
  for await (const row of rows) {
    validRow({ kind: "row", ...row });
    if (!present) throw new TypeError("An absent NDK cache has rows");
    const index = NDK_CACHE_STORES.indexOf(row.store);
    if (index < storeIndex) throw new TypeError("NDK cache stores are out of order");
    storeIndex = index;
    const key = row.store + "\0" + JSON.stringify(row.key);
    if (seen.has(key)) throw new TypeError("Duplicate NDK cache key");
    seen.add(key);
    const line = JSON.stringify({ kind: "row", ...row });
    if (encoder.encode(line).byteLength > MAX_LINE)
      throw new TypeError("NDK cache row is too large");
    digest = await chain(digest, line);
    stores[row.store]++;
    if (++count > MAX_ROWS) throw new TypeError("Too many NDK cache rows");
    yield encoder.encode(line + "\n");
  }
  yield encoder.encode(JSON.stringify({ kind: "end", count, stores, sha256: digest }) + "\n");
}

async function* lines(source: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  for await (const bytes of source) {
    pending += decoder.decode(bytes, { stream: true });
    let newline: number;
    while ((newline = pending.indexOf("\n")) >= 0) {
      if (encoder.encode(pending.slice(0, newline)).byteLength > MAX_LINE)
        throw new TypeError("NDK cache line is too large");
      yield pending.slice(0, newline);
      pending = pending.slice(newline + 1);
    }
    if (encoder.encode(pending).byteLength > MAX_LINE)
      throw new TypeError("NDK cache line is too large");
  }
  pending += decoder.decode();
  if (pending) yield pending;
}

/** Returns the verified count/digest only after the final end record. */
export async function* parseNdkCacheTransfer(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<NdkCacheRow, NdkCacheReceipt> {
  let phase: "head" | "rows" | "end" = "head";
  let present = false;
  let version = 0;
  let digest = "";
  let count = 0;
  let storeIndex = 0;
  const stores = counts();
  const seen = new Set<string>();
  for await (const line of lines(source)) {
    if (!line || encoder.encode(line).byteLength > MAX_LINE || phase === "end")
      throw new TypeError("Invalid NDK cache transfer line");
    const value: unknown = JSON.parse(line);
    if (phase === "head") {
      if (
        !exactKeys(value, ["kind", "schema", "present", "version"]) ||
        value.kind !== "head" ||
        value.schema !== 1 ||
        typeof value.present !== "boolean" ||
        !Number.isSafeInteger(value.version) ||
        (value.version as number) < 0 ||
        value.present !== (value.version as number) > 0
      )
        throw new TypeError("Unsupported NDK cache transfer format");
      present = value.present;
      version = value.version as number;
      digest = await chain("", line);
      phase = "rows";
      continue;
    }
    if (exactKeys(value, ["kind", "count", "stores", "sha256"]) && value.kind === "end") {
      if (
        value.count !== count ||
        value.sha256 !== digest ||
        !portable(value.stores) ||
        JSON.stringify(value.stores) !== JSON.stringify(stores)
      )
        throw new TypeError("NDK cache transfer digest or counts differ");
      phase = "end";
      continue;
    }
    validRow(value);
    if (!present) throw new TypeError("An absent NDK cache has rows");
    const index = NDK_CACHE_STORES.indexOf(value.store);
    if (index < storeIndex) throw new TypeError("NDK cache stores are out of order");
    storeIndex = index;
    const key = value.store + "\0" + JSON.stringify(value.key);
    if (seen.has(key)) throw new TypeError("Duplicate NDK cache key");
    seen.add(key);
    digest = await chain(digest, line);
    stores[value.store]++;
    if (++count > MAX_ROWS) throw new TypeError("Too many NDK cache rows");
    yield { store: value.store, key: value.key, value: value.value };
  }
  if (phase !== "end") throw new TypeError("NDK cache transfer is incomplete");
  return { present, version, count, sha256: digest, stores };
}
