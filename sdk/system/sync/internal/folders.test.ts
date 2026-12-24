import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindVfsFolders } from "../../testing/internal/folders.ts";
import { defaultSyncRoot, syncRoot } from "./folders.ts";

let release = () => {};
beforeAll(() => {
  release = bindVfsFolders();
});
afterAll(() => {
  release();
});

test("a share's folder is kept as one plain path", () => {
  expect(syncRoot(`${defaultSyncRoot()}/Recipes`)).toBe("/Home/Sync/Recipes");
  expect(syncRoot("//Home/Pictures/")).toBe("/Home/Pictures");
  // A program may sync its own data.
  expect(syncRoot("/Home/Library/calendar/Work")).toBe("/Home/Library/calendar/Work");
});

test("a folder that holds every program's data is never synced, however it is spelled", () => {
  for (const path of ["/", "/Home", "//Home/", "/Home/Library", "/Home//Library/"])
    expect(() => syncRoot(path), path).toThrow(
      // The code is what the Sync window tells the reason by.
      expect.objectContaining({ code: "HOLDS_APP_DATA" }),
    );
});

test("the folder with every share's keys is never synced", () => {
  expect(() => syncRoot("/Home/Library/sync")).toThrow("holds the keys");
  expect(() => syncRoot("/Home/Library/sync/shares")).toThrow("holds the keys");
});

test("an invite's name cannot lead out of the sync folder", () => {
  expect(() => syncRoot(`${defaultSyncRoot()}/../Library`)).toThrow("not a folder's path");
});

test("a folder whose policy says no sync is refused", () => {
  expect(() => syncRoot("/Home/Library/linux/etc")).toThrow("Folder policy disables sync");
});
