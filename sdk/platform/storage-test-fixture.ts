// Explicit in-memory host for persistence tests. Never installed by production imports.
import { bindStorageHost, type KeyValueStorage } from "./storage-host.ts";

function memoryStore(values: Map<string, string>): KeyValueStorage {
  return {
    entries: (prefix = "") => [...values].filter(([key]) => key.startsWith(prefix)),
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      values.set(key, String(value));
    },
    delete: (key) => {
      values.delete(key);
    },
    clear: () => {
      values.clear();
    },
  };
}

export function bindTestStorage(local: Map<string, string>): () => void {
  return bindStorageHost({
    local: memoryStore(local),
    session: memoryStore(new Map()),
    onLocalChange: () => () => {},
  });
}
