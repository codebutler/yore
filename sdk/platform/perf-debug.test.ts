import { expect, test } from "bun:test";
import { debugFlag } from "./perf-debug.ts";
import { bindStorageHost, type StorageChange, type StorageHost } from "./storage-host.ts";

function countingHost() {
  const values = new Map<string, string>();
  const listeners = new Set<(change: StorageChange) => void>();
  let reads = 0;
  const host: StorageHost = {
    local: {
      get(key) {
        reads++;
        return values.get(key) ?? null;
      },
      set(key, value) {
        values.set(key, value);
        for (const listener of listeners) listener({ key, origin: "local" });
      },
      delete(key) {
        values.delete(key);
        for (const listener of listeners) listener({ key, origin: "local" });
      },
      clear() {
        values.clear();
      },
      entries: () => [...values],
    },
    session: {
      get: () => null,
      set() {},
      delete() {},
      clear() {},
      entries: () => [],
    },
    onLocalChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { host, values, reads: () => reads };
}

test("a debug flag is read once per second, not on every check, and follows this session's writes", async () => {
  const { host, values, reads } = countingHost();
  const unbind = bindStorageHost(host);
  try {
    for (let i = 0; i < 1000; i++) expect(debugFlag("yore.test.flagDebug")).toBe(false);
    expect(reads()).toBe(1);
    // This session's write is seen at once.
    host.local.set("yore.test.flagDebug", "1");
    expect(debugFlag("yore.test.flagDebug")).toBe(true);
    expect(reads()).toBe(2);
    // A write the host does not report (another process) is seen once the
    // value is a second old.
    values.set("yore.test.flagDebug", "0");
    expect(debugFlag("yore.test.flagDebug")).toBe(true);
    await Bun.sleep(1050);
    expect(debugFlag("yore.test.flagDebug")).toBe(false);
  } finally {
    unbind();
  }
});

test("on a host that cannot report writes, a flag is at most a second stale", async () => {
  const { host, values, reads } = countingHost();
  const unbind = bindStorageHost({
    ...host,
    onLocalChange() {
      throw new Error("storage.onLocalChange is unavailable here");
    },
  });
  try {
    expect(debugFlag("yore.test.quietFlagDebug")).toBe(false);
    values.set("yore.test.quietFlagDebug", "1");
    // Not reported: the cached value stands, for at most FLAG_READ_MS.
    expect(debugFlag("yore.test.quietFlagDebug")).toBe(false);
    expect(reads()).toBe(1);
    await Bun.sleep(1050);
    expect(debugFlag("yore.test.quietFlagDebug")).toBe(true);
    expect(reads()).toBe(2);
  } finally {
    unbind();
  }
});

test("rebinding the storage host starts a fresh cache", () => {
  const first = countingHost();
  const unbindFirst = bindStorageHost(first.host);
  try {
    expect(debugFlag("yore.test.rebindFlagDebug")).toBe(false);
  } finally {
    unbindFirst();
  }
  const second = countingHost();
  second.values.set("yore.test.rebindFlagDebug", "1");
  const unbindSecond = bindStorageHost(second.host);
  try {
    expect(debugFlag("yore.test.rebindFlagDebug")).toBe(true);
  } finally {
    unbindSecond();
  }
});
