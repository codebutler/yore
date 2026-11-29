// The desktop's `@libraries/` root is the user's Wrench library folder,
// asked of whichever filesystem is bound, without Wrench running.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindVfsFolders } from "../system/testing/internal/folders.ts";
import { resolveLibraryPath } from "./module-names.ts";
import { registerDesktopImportRoots } from "./import-roots.ts";

let release: () => void = () => {};
beforeAll(() => {
  release = bindVfsFolders();
  registerDesktopImportRoots();
});
afterAll(() => {
  release();
});

test("@libraries/ names a file in the Wrench app's Libraries folder", () => {
  expect(resolveLibraryPath("/Home/Documents/Hearts.wrench", "@libraries/Card Table.wrench")).toBe(
    "/Home/Library/wrench/Libraries/Card Table.wrench",
  );
});
