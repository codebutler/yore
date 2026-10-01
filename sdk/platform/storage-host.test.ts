import { expect, test } from "bun:test";
import { bindStorageHost, type KeyValueStorage, type StorageHost } from "./storage-host.ts";
import {
  readLocalStorageResult,
  readLocalStoragePrefix,
  writeLocalStorage,
  readSessionStorage,
  writeSessionStorage,
  onLocalStorageKeyChange,
} from "./storage.ts";
import { getItem, setItem } from "./local-storage.ts";
function store(): KeyValueStorage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
}
function fixture() {
  const listeners = new Set<(key: string | null) => void>();
  const host: StorageHost = {
    local: store(),
    session: store(),
    onLocalChange: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    resetDatabases: async () => {},
  };
  return { host, listeners };
}
test("existing preference and raw storage APIs share the explicitly owned host stores", () => {
  const { host, listeners } = fixture();
  const release = bindStorageHost(host);
  try {
    expect(readLocalStorageResult("missing")).toEqual({ available: true, value: null });
    expect(writeLocalStorage("yore.a", "1")).toBe(true);
    expect(getItem("yore.a")).toBe("1");
    setItem("yore.b", "2");
    expect(readLocalStoragePrefix("yore.")).toEqual({ "yore.a": "1", "yore.b": "2" });
    expect(writeSessionStorage("yore.a", "session")).toBe(true);
    expect(readSessionStorage("yore.a")).toBe("session");
    expect(getItem("yore.a")).toBe("1");
    let changes = 0;
    const stop = onLocalStorageKeyChange("yore.a", () => changes++);
    for (const listener of listeners) {
      listener("yore.b");
      listener("yore.a");
    }
    expect(changes).toBe(1);
    stop();
    expect(listeners.size).toBe(0);
  } finally {
    release();
  }
  expect(readLocalStorageResult("yore.a")).toEqual({ available: false, value: null });
});
test("storage binding rejects overlap and stale disposal cannot unbind a new lifetime", () => {
  const { host } = fixture();
  const first = bindStorageHost(host);
  expect(() => bindStorageHost(host)).toThrow("already bound");
  first();
  const second = bindStorageHost(host);
  first();
  expect(writeLocalStorage("alive", "yes")).toBe(true);
  second();
  expect(writeLocalStorage("gone", "no")).toBe(false);
});
