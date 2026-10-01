// Explicit in-memory host for persistence tests. Never installed by production imports.
import { bindStorageHost, type KeyValueStorage } from "./storage-host.ts";

function memoryStore(values: Map<string, string>): KeyValueStorage {
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, String(value));
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
}

export function bindTestStorage(local: Map<string, string>): () => void {
  return bindStorageHost({
    local: memoryStore(local),
    session: memoryStore(new Map()),
    onLocalChange: () => () => {},
    resetDatabases: async () => {},
  });
}
