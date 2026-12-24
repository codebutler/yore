// Where Wrench seeds its shipped libraries: each one a sample imports, at
// the place that import names (`@libraries/…`, the user's library folder).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindVfsFolders } from "../../sdk/system/testing/internal/folders.ts";
import { registerDesktopImportRoots } from "../../sdk/wren/import-roots.ts";
import { isShippedLibrary, wrenchLibraryFiles } from "./sample-files.ts";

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

test("a shipped library is Yore's own until its text or place is another", async () => {
  const assets = { read: () => Promise.resolve(new TextEncoder().encode("the library")) };
  const at = "/Home/Library/wrench/Libraries/Card Table.wrench";
  const shipped = (path: string, text: string) => isShippedLibrary(assets, path, text);
  expect(await shipped(at, "the library")).toBe(true);
  expect(await shipped(at, "the library, changed")).toBe(false);
  expect(await shipped("/Home/Downloads/Card Table.wrench", "the library")).toBe(false);
});
