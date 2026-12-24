import { expect, test } from "bun:test";
import { shareRefusal } from "./store.ts";

test("a folder that was not shared says why, and what to do", () => {
  const say = (answer: Parameters<typeof shareRefusal>[0], path: string, shared: string[] = []) =>
    shareRefusal(answer, path, shared);
  expect(say("added", "/Music")).toBeNull();
  expect(say("hidden", "/.ssh")).toBe(
    "This folder can hold passwords and keys. It can’t be shared.",
  );
  expect(say("inside", "/Documents/Papers", ["/Music", "/Documents"])).toBe(
    "“Papers” is already shared with “Documents”.",
  );
  expect(say("holds", "/Documents", ["/Documents/Old/Papers"])).toBe(
    "“Papers” in this folder is already shared. Stop sharing it first.",
  );
  expect(say("duplicate", "/Music", ["/Music"])).toBe("“Music” is already shared.");
  expect(say("reserved", "")).toContain("Choose a folder in it.");
  expect(say("reserved", "/Trash")).toContain("“Trash”");
});
