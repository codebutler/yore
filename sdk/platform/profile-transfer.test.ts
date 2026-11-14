import { fixturePromise } from "../std/testing/promise.ts";
import { required as requireFixture } from "../std/testing/required.ts";
import { expect, test } from "bun:test";
import { createTestServiceStorage } from "./service-storage-test-fixture.ts";
import { STORES } from "./service-storage-host.ts";
import {
  exportProfileStorage,
  importProfileStorage,
  validateProfileStorage,
} from "./profile-transfer.ts";
import type { StorageHost } from "./storage-host.ts";

function settings(initial: [string, string][] = []): StorageHost {
  const values = new Map(initial);
  return {
    local: {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => void values.set(key, value),
      delete: (key) => void values.delete(key),
      clear: () => {
        values.clear();
      },
      entries: (prefix = "") => [...values].filter(([key]) => key.startsWith(prefix)),
    },
    session: {
      get: () => null,
      set: () => {},
      delete: () => {},
      clear: () => {},
      entries: () => [],
    },
    onLocalChange: () => () => {},
  };
}

test("portable storage round-trips preferences, every service database, bytes and nested values", async () => {
  const originalSettings = settings([
    ["yore.wallpaper", "Snow"],
    ["yore.network", "enabled"],
  ]);
  const originalServices = createTestServiceStorage();
  for (const [name, stores] of Object.entries(STORES) as [
    keyof typeof STORES,
    (typeof STORES)[keyof typeof STORES],
  ][]) {
    await originalServices.transaction(name, stores, "readwrite", async (tx) => {
      for (const store of stores) {
        const value =
          store === "uploads"
            ? { id: `${name}:${store}`, uploadedAt: 9 }
            : {
                bytes: new Uint8Array([0, 255, 7]),
                nested: [undefined, -0, { __proto__: null, label: "é" }],
              };
        await tx.put(store, `${name}:${store}`, value);
      }
    });
  }
  const snapshot = await exportProfileStorage(originalSettings, originalServices);
  const parsed = JSON.parse(JSON.stringify(snapshot)) as unknown;
  const restoredSettings = settings();
  const restoredServices = createTestServiceStorage();
  await importProfileStorage(parsed, restoredSettings, restoredServices);
  expect((await exportProfileStorage(restoredSettings, restoredServices)).sha256).toBe(
    snapshot.sha256,
  );
  expect(restoredSettings.local.entries().sort()).toEqual(originalSettings.local.entries().sort());
  const row = (await restoredServices.transaction("chat", ["messages"], "readonly", (tx) =>
    tx.get("messages", "chat:messages"),
  )) as { bytes: Uint8Array; nested: unknown[] };
  expect([...row.bytes]).toEqual([0, 255, 7]);
  expect(Object.is(row.nested[1], -0)).toBe(true);
  expect(row.nested[0]).toBeUndefined();
});

test("validation rejects changed bytes, missing stores, duplicate settings and an unknown schema", async () => {
  const snapshot = await exportProfileStorage(settings([["a", "1"]]), createTestServiceStorage());
  const changed = structuredClone(snapshot);
  changed.settings[0][1] = "2";
  {
    expect(validateProfileStorage(changed)).rejects.toThrow("manifest");
    await Promise.resolve();
  }
  const duplicate = structuredClone(snapshot);
  duplicate.settings.push(["a", "1"]);
  {
    expect(validateProfileStorage(duplicate)).rejects.toThrow("duplicate");
    await Promise.resolve();
  }
  const missing = structuredClone(snapshot);
  missing.databases.pop();
  {
    expect(validateProfileStorage(missing)).rejects.toThrow("Missing profile database");
    await Promise.resolve();
  }
  {
    expect(validateProfileStorage({ ...snapshot, schema: 2 })).rejects.toThrow("schema");
    await Promise.resolve();
  }
});

test("a changed service row is rejected before any destination write", async () => {
  const services = createTestServiceStorage();
  await services.transaction("wire", ["partials"], "readwrite", (tx) =>
    tx.put("partials", "part", { data: new Uint8Array([1, 2]) }),
  );
  const snapshot = structuredClone(await exportProfileStorage(settings(), services));
  const wire = requireFixture(
    snapshot.databases.find((db) => db.name === "wire"),
    'profile-transfer.test.ts:92: expected snapshot.databases.find((db) => db.name === "wire")',
  );
  Object.assign(wire.stores[0].rows[0], { value: ["string", "changed"] });
  const destination = createTestServiceStorage();
  {
    expect(importProfileStorage(snapshot, settings(), destination)).rejects.toThrow("corrupt");
    await Promise.resolve();
  }
  expect(
    await destination.transaction("wire", ["partials"], "readonly", (tx) => tx.entries("partials")),
  ).toEqual([]);
});

test("an occupied destination is refused before any settings or service rows change", async () => {
  const source = await exportProfileStorage(
    settings([["new", "value"]]),
    createTestServiceStorage(),
  );
  const targetSettings = settings([["old", "kept"]]);
  const targetServices = createTestServiceStorage();
  {
    expect(importProfileStorage(source, targetSettings, targetServices)).rejects.toThrow(
      "settings",
    );
    await Promise.resolve();
  }
  expect(targetSettings.local.entries()).toEqual([["old", "kept"]]);
});

test("unsupported row shapes fail export instead of dropping fields", async () => {
  const services = createTestServiceStorage();
  await services.transaction("web", ["kv"], "readwrite", (tx) =>
    tx.put("kv", "date", { created: new Date() }),
  );
  {
    expect(exportProfileStorage(settings(), services)).rejects.toThrow(
      "Unsupported profile object type",
    );
    await Promise.resolve();
  }
});

test("export refuses a service host that reports an incomplete legacy copy", async () => {
  const services = Object.assign(createTestServiceStorage(), {
    assertExportComplete: () => {
      return fixturePromise(() => {
        throw new Error("legacy database copy is incomplete");
      });
    },
  });
  {
    expect(exportProfileStorage(settings(), services)).rejects.toThrow("legacy database copy");
    await Promise.resolve();
  }
});
