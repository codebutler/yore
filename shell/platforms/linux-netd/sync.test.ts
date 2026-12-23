import { expect, test } from "bun:test";
import { statesIn } from "./sync.ts";

test("a folder's marks are those of what is right in it", () => {
  expect(
    statesIn("/home/a/Sync", {
      "/home/a/Sync/One.txt": "synced",
      "/home/a/Sync/In/Two.txt": "synced",
      "/home/a/Sync 2/Three.txt": "syncing-up",
    }),
  ).toEqual({ "/home/a/Sync/One.txt": "synced" });
});
