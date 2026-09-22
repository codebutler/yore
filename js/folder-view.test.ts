import { expect, test } from "bun:test";
import { columnPlainClick, columnSaveFolder } from "./folder-view.ts";

test("an unselectable file click does not clear a chosen folder", () => {
  const chosen = new Set(["/Home/Projects"]);
  expect(columnPlainClick({ type: "file" }, false, "/Home/Projects/notes.txt", chosen)).toBeNull();
});

test("an unselectable folder drills without dropping the current selection", () => {
  const chosen = new Set(["/Home/notes.txt"]);
  const next = columnPlainClick({ type: "folder" }, false, "/Home/Projects", chosen);
  expect(next).toEqual({ focus: "/Home/Projects", selection: chosen });
});

test("a selectable row becomes the selection", () => {
  const next = columnPlainClick({ type: "folder" }, true, "/Home/Projects", new Set(["/Home"]));
  expect(next?.focus).toBe("/Home/Projects");
  expect([...(next?.selection ?? [])]).toEqual(["/Home/Projects"]);
});

test("a save uses the focused folder before its column has listed", () => {
  expect(columnSaveFolder("/Home", "/Home/Projects", true)).toBe("/Home/Projects");
  expect(columnSaveFolder("/Home", "/Home/Projects/notes.txt", false)).toBe("/Home/Projects");
  expect(columnSaveFolder("/Home", null, false)).toBe("/Home");
  expect(columnSaveFolder("/Home", "/Other/place", true)).toBe("/Home");
});
