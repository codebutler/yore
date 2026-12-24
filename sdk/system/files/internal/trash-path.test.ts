import { expect, test } from "bun:test";
import { isInTrash } from "./trash-path.ts";

test("an item is in the Trash in its folder, or in the trash of another volume", () => {
  const trash = "/home/a/.local/share/Trash/files";
  for (const path of [`${trash}/a.txt`, "/mnt/data/.Trash-1000/files/a.txt", "/.Trash-0/files/f/b"])
    expect(isInTrash(path, trash)).toBe(true);
  for (const path of [
    trash,
    "/mnt/data/.Trash-1000/files",
    "/mnt/data/.Trash-1000/info/a.txt.trashinfo",
    "/home/a/files/a.txt",
    null,
    undefined,
  ])
    expect(isInTrash(path, trash)).toBe(false);
});
