import { resolve } from "node:path";
import { createRecordStore } from "./record-store.ts";
import { createNativeStoragePolicy } from "../../sdk/platform/native/storage.ts";

/** Bun's existing preference database and schema. */
export function createNativePreferenceRecords(directory: string) {
  return createRecordStore<string>({
    path: resolve(directory, "yore-preferences.sqlite3"),
    table: "preferences",
    valueType: "TEXT",
    name: "Native storage",
    encode: (value) => value,
    decode: (value) => {
      if (typeof value !== "string") throw new TypeError("Invalid preference value");
      return value;
    },
  });
}

export function createNativeStorage(directory: string) {
  return createNativeStoragePolicy(createNativePreferenceRecords(directory));
}
