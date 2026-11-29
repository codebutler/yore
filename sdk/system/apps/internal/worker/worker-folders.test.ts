import { expect, test } from "bun:test";
import { YoreError } from "../../../../std/errors.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";
import { FOLDER_NAMES } from "../../../files/internal/folder-names.ts";
import { namedFolderTable, workerFolders } from "./worker-folders.ts";

test("the page's table names every folder, null where the filesystem refuses it", () => {
  const table = namedFolderTable({
    folder: (name) => {
      if (name === "shared") throw new YoreError("ENOTSUP: no shared folder", "ENOTSUP");
      return vfsFolder(name);
    },
    appDataRoot: vfsAppDataRoot,
  });
  expect(Object.keys(table.folders).sort()).toEqual([...FOLDER_NAMES].sort());
  expect(table.folders.documents).toBe("/Home/Documents");
  expect(table.folders.shared).toBeNull();
  expect(table.appDataRoot).toBe("/Home/Library");
});

test("a filesystem with no named folders gives an empty answer, not a failure", () => {
  const table = namedFolderTable({});
  expect(Object.values(table.folders).every((path) => path === null)).toBe(true);
  expect(table.appDataRoot).toBeNull();
});

test("the worker answers folder and appDataFolder synchronously from the table", () => {
  const answers = workerFolders(
    namedFolderTable({ folder: vfsFolder, appDataRoot: vfsAppDataRoot }),
  );
  // Plain values, not Promises: an app calls these without awaiting.
  expect(answers.folder("documents")).toBe(vfsFolder("documents"));
  expect(answers.folder("home")).toBe("/Home");
  expect(answers.appDataFolder("startup")).toBe(vfsAppDataFolder("startup"));
  expect(answers.appDataRoot()).toBe("/Home/Library");
  expect(() => answers.appDataFolder("a/b")).toThrow(/EINVAL/);
});

test("a folder the page's filesystem refused fails with ENOTSUP in the worker", () => {
  const answers = workerFolders({ folders: { home: "/Home" }, appDataRoot: null });
  expect(() => answers.folder("shared")).toThrow(/ENOTSUP/);
  expect(() => answers.appDataFolder("mail")).toThrow(/ENOTSUP/);
  expect(answers.folder("home")).toBe("/Home");
});
