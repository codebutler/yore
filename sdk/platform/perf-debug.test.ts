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
