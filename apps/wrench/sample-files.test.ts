// Where Wrench seeds its shipped libraries: each one a sample imports, at
// the place that import names (`@libraries/…`, the user's library folder).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { registerDesktopImportRoots } from "../../sdk/wren/import-roots.ts";
import { wrenchLibraryFiles } from "./sample-files.ts";

let release: () => void = () => {};
beforeAll(() => {
  release = bindVfsFolders();
  registerDesktopImportRoots();
});
afterAll(() => {
  release();
});

test("shipped libraries are seeded where their imports find them", () => {
  const files = wrenchLibraryFiles();
  expect(files.get("/Home/Library/wrench/Libraries/Card Table.wrench")).toBe(
    "card-table-library.wrench",
  );
  for (const path of files.keys()) expect(path.startsWith("/Home/Library/wrench/")).toBe(true);
});
