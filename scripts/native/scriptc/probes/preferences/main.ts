import { join } from "node:path";
import { createScriptcStorage, createScriptcPreferenceRecords } from "../../preferences.ts";
import { exercisePreferences } from "./scenario.ts";
const directory = process.argv[2];
if (!directory) throw new Error("Pass a profile directory");
exercisePreferences(
  () => createScriptcStorage(directory),
  () => createScriptcPreferenceRecords(join(directory, "yore-preferences.sqlite3")),
  process.argv[3] === "read",
);
