// Export NDK's browser Dexie database without reading the entire cache into
// memory. Preserve unpublished events and decrypted events alongside the
// relay-derived rows; the native profile must not silently discard them.
import {
  exportNdkCacheTransfer,
  NDK_CACHE_DATABASE,
  NDK_CACHE_STORES,
  type NdkCacheKey,
  type NdkCacheRow,
  type NdkCacheStore,
} from "../../sdk/system/nostr/internal/ndk-cache-transfer.ts";

type Writer = { write(bytes: Uint8Array): Promise<void> };
type PickerHost = typeof globalThis & {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{
    createWritable(): Promise<Writer & { close(): Promise<void>; abort(): Promise<void> }>;
  }>;
};

function existingDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NDK_CACHE_DATABASE);
    request.onupgradeneeded = () => {
      request.transaction?.abort();
      reject(new Error("NDK cache changed while opening it for export"));
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error || new Error("NDK cache could not be opened"));
    };
  });
}

function page(
  db: IDBDatabase,
  store: NdkCacheStore,
  after: IDBValidKey | null,
): Promise<{ keys: IDBValidKey[]; values: unknown[] }> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, "readonly");
    const object = transaction.objectStore(store);
    const range = after === null ? undefined : IDBKeyRange.lowerBound(after, true);
    const keys = object.getAllKeys(range, 64);
    const values = object.getAll(range, 64);
    transaction.oncomplete = () => {
      resolve({ keys: keys.result, values: values.result });
    };
    transaction.onerror = () => {
      reject(transaction.error || new Error("NDK cache read failed"));
    };
    transaction.onabort = () => {
      reject(transaction.error || new Error("NDK cache read aborted"));
    };
  });
}

function isCacheKey(value: unknown): value is NdkCacheKey {
  return (
    typeof value === "string" ||
    (Array.isArray(value) &&
      value.length === 2 &&
      value.every((part: unknown) => typeof part === "string"))
  );
}
function isCacheValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
async function* rows(db: IDBDatabase): AsyncGenerator<NdkCacheRow> {
  if (Array.from(db.objectStoreNames).join("\0") !== NDK_CACHE_STORES.join("\0"))
    throw new Error("NDK cache has an unrecognized store schema");
  for (const store of NDK_CACHE_STORES) {
    let after: IDBValidKey | null = null;
    for (;;) {
      const next = await page(db, store, after);
      if (next.keys.length !== next.values.length)
        throw new Error("NDK cache keys and rows changed during export");
      for (let index = 0; index < next.keys.length; index++) {
        const key = next.keys[index],
          value = next.values[index];
        if (!isCacheKey(key) || !isCacheValue(value))
          throw new TypeError("NDK cache contains a nonportable key or row");
        yield { store, key, value };
      }
      if (next.keys.length < 64) break;
      const last = next.keys.at(-1);
      if (last === undefined) throw new Error("Full NDK cache page has no final key");
      after = last;
    }
  }
}

/** The caller must keep NDK idle. The bounded writer receives at most one
 * record at a time; a missing database exports a verifiable empty section. */
export async function writeBrowserNdkCacheTransfer(writer: Writer): Promise<void> {
  if (typeof indexedDB.databases !== "function")
    throw new Error("This browser cannot enumerate NDK cache owners");
  const databases = await indexedDB.databases();
  if (databases.some((entry) => !entry.name))
    throw new Error("An IndexedDB owner has no name; NDK cache export is incomplete");
  const present = databases.some((entry) => entry.name === NDK_CACHE_DATABASE);
  const db = present ? await existingDatabase() : null;
  try {
    const source = db ? rows(db) : (async function* (): AsyncGenerator<NdkCacheRow> {})();
    for await (const bytes of exportNdkCacheTransfer(!!db, db?.version ?? 0, source))
      await writer.write(bytes);
  } finally {
    db?.close();
  }
}

/** Call from a user gesture: the browser opens the file-backed picker before
 * enumerating or reading the cache. */
export async function saveBrowserNdkCacheTransfer(): Promise<void> {
  const host = globalThis as PickerHost;
  if (!host.showSaveFilePicker)
    throw new Error("This browser cannot save a streamed NDK cache transfer");
  const handle = await host.showSaveFilePicker({
    suggestedName: "yore-ndk-cache.ndjson",
    types: [{ description: "Yore NDK cache", accept: { "application/x-ndjson": [".ndjson"] } }],
  });
  const writer = await handle.createWritable();
  try {
    await writeBrowserNdkCacheTransfer(writer);
    await writer.close();
  } catch (error) {
    try {
      await writer.abort();
    } catch {
      // Preserve the export failure.
    }
    throw error;
  }
}
