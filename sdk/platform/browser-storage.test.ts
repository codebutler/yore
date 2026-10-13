import { resetBrowserDatabases } from "./browser-session-reset.ts";
import { expect, test } from "bun:test";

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
      if (outcome === "success") await resetBrowserDatabases();
      else if (outcome === "error") await expect(resetBrowserDatabases()).rejects.toBe(failure);
      else await expect(resetBrowserDatabases()).rejects.toThrow("close other Yore tabs");
    }
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: {} });
    await expect(resetBrowserDatabases()).rejects.toThrow("cannot enumerate");
  } finally {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});
