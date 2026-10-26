import { expect, test } from "bun:test";
import {
  addEntry,
  arrangementKey,
  moveEntry,
  parseSavedToolbar,
  removeAt,
  resolveArrangement,
  serializeSavedToolbar,
} from "./toolbar-arrangement.ts";

test("a saved list wins, unknown ids drop, a duplicate keeps its first place", () => {
  expect(
    resolveArrangement(["a", "b"], ["b", "gone", "b", "separator"], new Set(["a", "b"])),
  ).toEqual(["b", "separator"]);
});

test("no saved list falls back to the defaults, still resolved", () => {
  expect(resolveArrangement(["a", "later", "b"], null, new Set(["a", "b"]))).toEqual(["a", "b"]);
  // A command registered later appears once it is known.
  expect(resolveArrangement(["a", "later", "b"], null, new Set(["a", "b", "later"]))).toEqual([
    "a",
    "later",
    "b",
  ]);
});

test("separators and spaces may repeat", () => {
  expect(
    resolveArrangement(
      [],
      ["separator", "a", "space", "separator", "flexible-space", "space"],
      new Set(["a"]),
    ),
  ).toEqual(["separator", "a", "space", "separator", "flexible-space", "space"]);
});

test("an empty saved list is an empty toolbar, not the defaults", () => {
  expect(resolveArrangement(["a"], [], new Set(["a"]))).toEqual([]);
});

test("addEntry inserts at an index, clamped", () => {
  expect(addEntry(["a", "b"], "c", 1)).toEqual(["a", "c", "b"]);
  expect(addEntry(["a", "b"], "c", 0)).toEqual(["c", "a", "b"]);
  expect(addEntry(["a", "b"], "c", 9)).toEqual(["a", "b", "c"]);
  expect(addEntry(["a", "b"], "c", -3)).toEqual(["c", "a", "b"]);
  // A command already on the toolbar moves there rather than doubling.
  expect(addEntry(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
  expect(addEntry(["a", "separator"], "separator", 0)).toEqual(["separator", "a", "separator"]);
});

test("removeAt takes out one place", () => {
  expect(removeAt(["a", "b", "c"], 1)).toEqual(["a", "c"]);
  expect(removeAt(["a", "b", "c"], 5)).toEqual(["a", "b", "c"]);
  expect(removeAt(["a", "b", "c"], -1)).toEqual(["a", "b", "c"]);
});

test("moveEntry moves one place to another", () => {
  expect(moveEntry(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
  expect(moveEntry(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
  expect(moveEntry(["a", "b", "c", "d"], 1, 1)).toEqual(["a", "b", "c", "d"]);
  expect(moveEntry(["a", "b", "c", "d"], 1, 9)).toEqual(["a", "c", "d", "b"]);
  expect(moveEntry(["a", "b"], 5, 0)).toEqual(["a", "b"]);
});

test("the key names the app, or system, and the toolbar", () => {
  expect(arrangementKey("text", "main")).toBe("yore-toolbar.text.main");
  expect(arrangementKey(null, "main")).toBe("yore-toolbar.system.main");
});

test("saved state round-trips; null fields are defaults; malformed is nothing saved", () => {
  const saved = { entries: ["a", "separator"], labels: "icons-and-text" as const, hidden: true };
  expect(parseSavedToolbar(serializeSavedToolbar(saved))).toEqual(saved);
  expect(JSON.parse(serializeSavedToolbar(saved))).toEqual(saved);
  const none = { entries: null, labels: null, hidden: null };
  expect(parseSavedToolbar(null)).toEqual(none);
  expect(parseSavedToolbar("{not json")).toEqual(none);
  expect(parseSavedToolbar("[1,2]")).toEqual(none);
  expect(parseSavedToolbar('{"entries":[1],"labels":"huge","hidden":"yes"}')).toEqual(none);
  expect(parseSavedToolbar('{"entries":null,"labels":"icons","hidden":false}')).toEqual({
    entries: null,
    labels: "icons",
    hidden: false,
  });
});
