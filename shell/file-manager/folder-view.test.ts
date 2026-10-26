import { expect, test } from "bun:test";
import {
  columnPlainClick,
  columnSaveFolder,
  columnStripReusable,
  selectionShownInListing,
} from "./folder-view.ts";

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

test("leaving columns drops a selection the current folder does not show", () => {
  const listing = ["/Home/Documents", "/Home/notes.txt"];
  const drilled = new Set(["/Home/Documents/draft.txt"]);
  expect(selectionShownInListing(drilled, listing)).toEqual([]);
  const mixed = new Set(["/Home/notes.txt", "/Home/Documents/draft.txt"]);
  expect(selectionShownInListing(mixed, listing)).toEqual(["/Home/notes.txt"]);
});

test("a column strip stays only while its root column is the current folder", () => {
  expect(columnStripReusable("/Home", "/Home")).toBe(true);
  expect(columnStripReusable("/Home", "/Home/Documents")).toBe(false);
  expect(columnStripReusable(null, "/Home")).toBe(false);
});

test("a save uses the focused folder before its column has listed", () => {
  expect(columnSaveFolder("/Home", "/Home/Projects", true)).toBe("/Home/Projects");
  expect(columnSaveFolder("/Home", "/Home/Projects/notes.txt", false)).toBe("/Home/Projects");
  expect(columnSaveFolder("/Home", null, false)).toBe("/Home");
  expect(columnSaveFolder("/Home", "/Other/place", true)).toBe("/Home");
});
