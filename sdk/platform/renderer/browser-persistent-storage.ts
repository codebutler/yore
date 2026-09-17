// Browser bootstrap for the renderer-neutral persistent value capability.

import type { PersistentValueStore } from "./persistent-storage.ts";

interface NativeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface StorageRuntime {
  localStorage?: NativeStorage;
}

function storage(): NativeStorage | undefined {
  return (globalThis as typeof globalThis & StorageRuntime).localStorage;
}

export function browserPersistentValueStore(): PersistentValueStore {
  return {
    read(key) {
      try {
        return storage()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    write(key, value) {
      try {
        const target = storage();
        if (!target) return false;
        target.setItem(key, value);
        return true;
      } catch {
        return false;
      }
    },
  };
}
