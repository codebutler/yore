import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createNativeStorage, createNativePreferenceRecords } from "../../../storage.ts";
import { exercisePreferences } from "./scenario.ts";
const directory = process.argv[2];
if (!directory) throw new Error("Pass a profile directory");
const path = join(directory, "yore-preferences.sqlite3");
if (process.argv[3] === "seed") {
  const db = new Database(path, { create: true });
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE preferences(key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(key)); INSERT INTO preferences VALUES('legacy','preserved'),('refused','old'); CREATE TRIGGER refuse_update BEFORE UPDATE ON preferences WHEN old.key='refused' BEGIN SELECT RAISE(ABORT,'write refused'); END;",
  );
  db.close();
} else {
  const baseline = process.env.PREFERENCES_BASELINE;
  const create = baseline ? (await import(baseline)).createNativeStorage : createNativeStorage;
  exercisePreferences(
    () => create(directory),
    () => createNativePreferenceRecords(directory),
    process.argv[3] === "read",
  );
}
