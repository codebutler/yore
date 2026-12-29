import { fixturePromise } from "../std/testing/promise.ts";
import { browserStorage } from "./browser-storage.ts";
import type { StorageChange } from "./storage-host.ts";
import { resetBrowserProfileStorage } from "./browser-session-reset.ts";
import { expect, test } from "bun:test";

test("factory reset rejects blocked and failed deletion instead of claiming success", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const failure = new Error("database deletion failed");
  try {
    for (const outcome of ["success", "error", "blocked"] as const) {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        value: {
          databases: () => fixturePromise(() => [{ name: "owned-db" }]),
          deleteDatabase(name: string) {
            expect(name).toBe("owned-db");
            const request: Record<string, unknown> = { error: failure };
            queueMicrotask(() => {
              (request[`on${outcome}`] as () => void)();
            });
            return request;
          },
        },
      });
      if (outcome === "success") await resetBrowserProfileStorage(undefined);
      else if (outcome === "error") {
        expect(resetBrowserProfileStorage(undefined)).rejects.toBe(failure);
        await Promise.resolve();
      } else {
        expect(resetBrowserProfileStorage(undefined)).rejects.toThrow("Close other Yore tabs");
        await Promise.resolve();
      }
    }
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {} });
    {
      expect(resetBrowserProfileStorage(undefined)).rejects.toThrow("cannot enumerate");
      await Promise.resolve();
    }
  } finally {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});

test("factory reset clears Home bytes before metadata and preserves unrelated OPFS entries", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const entries = new Set(["yorefs", "yorefs-seed-scope-v1", "unrelated"]);
  const deletedDatabases: string[] = [];
  const root = {
    removeEntry(name: string, options: FileSystemRemoveOptions) {
      expect(options.recursive).toBe(name === "yorefs");
      if (!entries.delete(name)) return Promise.reject(new DOMException(name, "NotFoundError"));
      return Promise.resolve();
    },
  } as FileSystemDirectoryHandle;
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      databases: () => fixturePromise(() => [{ name: "yore-vfs" }, { name: "yore-files" }]),
      deleteDatabase(name: string) {
        expect([...entries]).toEqual(["unrelated"]);
        deletedDatabases.push(name);
        const request: { onsuccess?: () => void } = {};
        queueMicrotask(() => request.onsuccess?.());
        return request;
      },
    },
  });
  try {
    const refusal = new DOMException("OPFS unavailable", "SecurityError");
    const failed = await resetBrowserProfileStorage({
      getDirectory: () => Promise.reject(refusal),
    }).catch((error: unknown) => error);
    expect(failed).toBe(refusal);
    expect(deletedDatabases).toEqual([]);
    const storage = { getDirectory: () => Promise.resolve(root) };
    await resetBrowserProfileStorage(storage);
    expect(deletedDatabases).toEqual(["yore-vfs", "yore-files"]);
    // A retry after an interrupted reset tolerates either Home entry already being gone.
    await resetBrowserProfileStorage(storage);
    expect(deletedDatabases).toHaveLength(4);
  } finally {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});

test("browser maps publish own changes once, ignore external writes, and enumerate snapshots", () => {
  const originals = ["window", "localStorage", "sessionStorage"].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  );
  const values = new Map<string, string>();
  const local = {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    clear: () => {
      values.clear();
    },
  };
  const events = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: events });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: local });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {} });
  const changes: StorageChange[] = [];
  const stop = browserStorage.onLocalChange((change) => changes.push(change));
  try {
    browserStorage.local.set("pref.a", "1");
    browserStorage.local.set("pref.a", "1");
    browserStorage.local.set("other", "2");
    const snapshot = browserStorage.local.entries("pref.");
    browserStorage.local.delete("pref.a");
    expect(snapshot).toEqual([["pref.a", "1"]]);
    const external = (area: object, key: string | null) => {
      const event = new Event("storage");
      Object.defineProperties(event, { storageArea: { value: area }, key: { value: key } });
      events.dispatchEvent(event);
    };
    external({}, "ignored-session-key");
    external(local, "pref.external");
    external(local, null);
    browserStorage.local.clear();
    browserStorage.local.clear();
    expect(changes).toEqual([
      { key: "pref.a", origin: "local" },
      { key: "other", origin: "local" },
      { key: "pref.a", origin: "local" },
      { key: null, origin: "local" },
    ]);
    stop();
    external(local, "after-dispose");
    expect(changes).toHaveLength(4);
  } finally {
    stop();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
