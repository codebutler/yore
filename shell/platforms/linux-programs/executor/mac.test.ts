import { expect, test } from "bun:test";
import { engineFolders, folderOnDisk, inHome } from "./mac.ts";

test("the home folder is on the disk, but for what is hidden", () => {
  const hidden = ["/home/ann/.local/share/yore"];
  expect(inHome("/home/ann/Games/Lode", "/home/ann", hidden)).toBe("Home/Games/Lode");
  expect(inHome("/home/ann", "/home/ann", hidden)).toBe("Home");
  expect(inHome("/home/ann/.local/share/yore/executor/Mac", "/home/ann", hidden)).toBeNull();
  expect(inHome("/home/anna/Lode", "/home/ann", hidden)).toBeNull();
  expect(inHome("/run/media/ann/STICK", "/home/ann", hidden)).toBeNull();
});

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
