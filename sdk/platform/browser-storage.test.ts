import { expect, test } from "bun:test";
import { browserStorage } from "./browser-storage.ts";

test("factory reset rejects blocked and failed deletion instead of claiming success", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const failure = new Error("database deletion failed");
  try {
    for (const outcome of ["success", "error", "blocked"] as const) {
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        value: {
          databases: async () => [{ name: "owned-db" }],
          deleteDatabase(name: string) {
            expect(name).toBe("owned-db");
            const request: Record<string, unknown> = { error: failure };
            queueMicrotask(() => (request[`on${outcome}`] as () => void)());
            return request;
          },
        },
      });
      if (outcome === "success") await browserStorage.resetDatabases();
      else if (outcome === "error")
        await expect(browserStorage.resetDatabases()).rejects.toBe(failure);
      else await expect(browserStorage.resetDatabases()).rejects.toThrow("close other Yore tabs");
    }
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {} });
    await expect(browserStorage.resetDatabases()).rejects.toThrow("cannot enumerate");
  } finally {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});
