// Explicit in-memory host for persistence tests. Never installed by production imports.
import { bindStorageHost, type KeyValueStorage, type StorageChange } from "./storage-host.ts";

function memoryStore(
  values: Map<string, string>,
  changed: (key: string | null) => void = () => {},
): KeyValueStorage {
  return {
    entries: (prefix = "") => [...values].filter(([key]) => key.startsWith(prefix)),
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, value);
      changed(key);
    },
    delete: (key) => {
      values.delete(key);
      changed(key);
    },
    clear: () => {
      values.clear();
      changed(null);
    },
  };
}

/** `tellsWrites`: whoever follows a key hears of this session's own writes, as
 *  the browser's and the desktop's hosts tell them. */
export function bindTestStorage(
  local: Map<string, string>,
  options: { readonly tellsWrites?: boolean } = {},
): () => void {
  const listeners = new Set<(change: StorageChange) => void>();
  return bindStorageHost({
    local: memoryStore(local, (key) => {
      if (options.tellsWrites)
        for (const listener of Array.from(listeners)) listener({ key, origin: "local" });
    }),
    session: memoryStore(new Map()),
    onLocalChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
}
