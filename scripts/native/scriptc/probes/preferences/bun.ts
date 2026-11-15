import { join } from "node:path";
import { Database } from "bun:sqlite";
import { createNativeStorage, createNativePreferenceRecords } from "../../../storage.ts";
import { exercisePreferences } from "./scenario.ts";
const directory = process.argv[2];
if (!directory) throw new Error("Pass a profile directory");
const path = join(directory, "yore-preferences.sqlite3");
if (process.argv[3] === "seed") {
  const db = new Database(path, { create: true });
  db.run(
    "PRAGMA journal_mode=WAL; CREATE TABLE preferences(key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(key)); INSERT INTO preferences VALUES('legacy','preserved'),('refused','old'); CREATE TRIGGER refuse_update BEFORE UPDATE ON preferences WHEN old.key='refused' BEGIN SELECT RAISE(ABORT,'write refused'); END;",
  );
  db.close();
} else {
  const baseline = process.env.PREFERENCES_BASELINE;
  let create = createNativeStorage;
  if (baseline) {
    const module: unknown = await import(baseline);
    if (
      typeof module !== "object" ||
      module === null ||
      !("createNativeStorage" in module) ||
      typeof module.createNativeStorage !== "function"
    )
      throw new TypeError("Preferences baseline exports no storage factory");
    const factory = module.createNativeStorage;
    create = (directory) => {
      const owner: unknown = Reflect.apply(factory, undefined, [directory]);
      if (!isStorageOwner(owner))
        throw new TypeError("Preferences baseline returned no storage owner");
      return owner;
    };
  }
  exercisePreferences(
    () => create(directory),
    () => createNativePreferenceRecords(directory),
    process.argv[3] === "read",
  );
}

/** The baseline factory's actual consumed storage ABI, with its original owner identity. */
function isStorageOwner(value: unknown): value is ReturnType<typeof createNativeStorage> {
  if (
    typeof value !== "object" ||
    value === null ||
    !("dispose" in value) ||
    typeof value.dispose !== "function" ||
    !("onLocalChange" in value) ||
    typeof value.onLocalChange !== "function"
  )
    return false;
  for (const name of ["local", "session"] as const) {
    if (!(name in value)) return false;
    const store: unknown = value[name];
    if (typeof store !== "object" || store === null) return false;
    for (const method of ["entries", "get", "set", "delete", "clear"] as const)
      if (!(method in store) || typeof Reflect.get(store, method) !== "function") return false;
  }
  return true;
}
