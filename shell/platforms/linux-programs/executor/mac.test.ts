import { expect, test } from "bun:test";
import { engineFolders, folderOnDisk } from "./mac.ts";

test("a program's folder takes the place of nothing else on the disk", () => {
  expect(folderOnDisk("/home/ann/Lode Runner", false)).toBe("Lode Runner");
  expect(folderOnDisk("/home/ann/System Folder", false)).toBe("Program");
  expect(folderOnDisk("/home/ann/.local/share/yore/executor/Kept/Lode (ab12)", true)).toBe(
    "Program",
  );
});

test("the engine's own files are apart from the disk", () => {
  const folders = engineFolders("/Macintosh HD", "/settings", "");
  expect(folders.LocalVolume).toBe("/Macintosh HD");
  expect(folders.SystemFolder).toBe("/Macintosh HD/System Folder");
  const others = Object.entries(folders).filter(([key]) => !/^(Local|System|MacV)/.test(key));
  expect(others.every(([, path]) => path.startsWith("/settings/"))).toBe(true);
});
