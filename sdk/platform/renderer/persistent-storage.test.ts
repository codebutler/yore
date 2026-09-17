import { expect, test } from "bun:test";
import {
  readPersistentValue,
  setPersistentValueStore,
  writePersistentValue,
} from "./persistent-storage.ts";

test("persistent values delegate reads and writes to the installed store", () => {
  const values = new Map<string, string>();
  setPersistentValueStore({
    read: (key) => values.get(key) ?? null,
    write: (key, value) => {
      values.set(key, value);
      return true;
    },
  });

  expect(readPersistentValue("theme")).toBeNull();
  expect(writePersistentValue("theme", "dark")).toBe(true);
  expect(readPersistentValue("theme")).toBe("dark");

  setPersistentValueStore({ read: () => null, write: () => false });
});

test("persistent value failures are converted to safe defaults", () => {
  setPersistentValueStore({
    read: () => {
      throw new Error("unavailable");
    },
    write: () => {
      throw new Error("unavailable");
    },
  });

  expect(readPersistentValue("theme")).toBeNull();
  expect(writePersistentValue("theme", "dark")).toBe(false);

  setPersistentValueStore({ read: () => null, write: () => false });
});
