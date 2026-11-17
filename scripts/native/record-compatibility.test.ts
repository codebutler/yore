import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serialize, deserialize } from "node:v8";
import {
  createNativeStorage,
  createNativeIdentity,
  createNativeServiceStorage,
} from "./desktop.ts";

/** Seed the pre-E12 schemas directly, then read the new writes through SQL too.
 * This catches accidental migrations/codecs that fresh-profile tests cannot. */
test("existing native profile files remain readable and writable without a migration", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-record-compatibility-"));
  const identity = {
    nostrPrivKey: new Uint8Array([1, 2, 3]),
    screenName: "Existing",
    prefs: { nested: [true, null] },
  };
  const neighbors = { sharedPaths: ["/Shared"], sharingEnabled: true };
  try {
    const prefs = new Database(join(profile, "yore-preferences.sqlite3"));
    prefs.run("CREATE TABLE preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    prefs.query("INSERT INTO preferences VALUES (?,?)").run("accent", "purple");
    prefs.close();
    const keys = new Database(join(profile, "yore-identity.sqlite3"));
    keys.run(
      "CREATE TABLE records (key TEXT PRIMARY KEY, encoding TEXT NOT NULL, value BLOB NOT NULL)",
    );
    for (const [key, value] of [
      ["identity", identity],
      ["neighbors", neighbors],
    ] as const)
      keys
        .query("INSERT INTO records VALUES (?,?,?)")
        .run(key, "bun-v8-serialize-v1", serialize(value));
    keys.close();
    const services = new Database(join(profile, "yore-service-storage.sqlite3"));
    services.run(
      "CREATE TABLE service_records (database_name TEXT NOT NULL, store_name TEXT NOT NULL, key TEXT NOT NULL, value BLOB NOT NULL, PRIMARY KEY(database_name, store_name, key))",
    );
    services
      .query("INSERT INTO service_records VALUES (?,?,?,?)")
      .run("web", "kv", "counter", serialize({ count: 1 }));
    services.close();

    const storage = createNativeStorage(profile);
    const persistence = createNativeIdentity(profile);
    const records = createNativeServiceStorage(profile);
    try {
      expect(storage.local.get("accent")).toBe("purple");
      storage.local.set("accent", "blue");
      const saved = await persistence.getIdentity();
      expect(saved).toEqual(identity);
      expect(await persistence.readNeighborIdentity()).toEqual(neighbors);
      await persistence.setIdentity({
        ...required(saved, "scripts/native/record-compatibility.test.ts:58"),
        screenName: "Updated",
      });
      await records.transaction("web", ["kv"], "readwrite", async (tx) => {
        expect(await tx.get("kv", "counter")).toEqual({ count: 1 });
        await tx.put("kv", "counter", { count: 2 });
      });
    } finally {
      storage.dispose();
      persistence.dispose();
      await records.dispose();
    }
    for (const [file, query, expected] of [
      ["yore-preferences.sqlite3", "SELECT value FROM preferences WHERE key='accent'", "blue"],
      [
        "yore-identity.sqlite3",
        "SELECT value FROM records WHERE key='identity'",
        { ...identity, screenName: "Updated" },
      ],
      [
        "yore-service-storage.sqlite3",
        "SELECT value FROM service_records WHERE key='counter'",
        { count: 2 },
      ],
    ] as const) {
      const db = new Database(join(profile, file), { readonly: true });
      try {
        const row = required(
          db.query<{ value: string | Uint8Array }, []>(query).get(),
          "scripts/native/record-compatibility.test.ts:83",
        );
        expect(typeof row.value === "string" ? row.value : deserialize(row.value)).toEqual(
          expected,
        );
      } finally {
        db.close();
      }
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
