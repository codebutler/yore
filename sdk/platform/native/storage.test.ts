import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createNativeStorage,
  createNativePreferenceRecords,
} from "../../../scripts/native/storage.ts";
import { exercisePreferences } from "../../../scripts/native/scriptc/probes/preferences/scenario.ts";

test("native preference policy preserves existing rows and transaction/lifetime semantics", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-preferences-policy-"));
  try {
    const db = new Database(join(directory, "yore-preferences.sqlite3"), { create: true });
    db.exec(
      "CREATE TABLE preferences(key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(key)); INSERT INTO preferences VALUES('legacy','preserved'),('refused','old'); CREATE TRIGGER refuse_update BEFORE UPDATE ON preferences WHEN old.key='refused' BEGIN SELECT RAISE(ABORT,'write refused'); END;",
    );
    db.close();
    const create = () => createNativeStorage(directory);
    const records = () => createNativePreferenceRecords(directory);
    exercisePreferences(create, records, false);
    exercisePreferences(create, records, true);
    const owner = create();
    try {
      expect(owner.local.entries()).toEqual([
        ["legacy", "preserved"],
        ["persisted", "雪\u0000🙂"],
      ]);
    } finally {
      owner.dispose();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
