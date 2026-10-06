import { describe, expect, test } from "bun:test";
import {
  EMPTY_STRING_LIST,
  addItem,
  insertItem,
  removeItemAt,
  replaceItems,
  selectIndex,
  selectItem,
  setItem,
  setSorted,
} from "./string-list.ts";

const w = "List.x";

describe("string list", () => {
  test("adding, inserting and removing keep the selection on its item", () => {
    let s = replaceItems(EMPTY_STRING_LIST, ["a", "b", "c"], w);
    s = selectIndex(s, 1, w);
    s = insertItem(s, 0, "z", w);
    expect(s).toMatchObject({ items: ["z", "a", "b", "c"], selectedIndex: 2 });
    s = removeItemAt(s, 0, w);
    expect(s.selectedIndex).toBe(1);
    s = removeItemAt(s, 1, w);
    expect(s).toMatchObject({ items: ["a", "c"], selectedIndex: null });
    s = setItem(addItem(s, "d", w), 0, "A", w);
    expect(s.items).toEqual(["A", "c", "d"]);
  });

  test("sorted puts each item where sorting does, and the selection follows", () => {
    let s = setSorted(replaceItems(EMPTY_STRING_LIST, ["pear", "apple"], w), true);
    s = selectItem(s, "pear", w);
    s = addItem(s, "fig", w);
    expect(s).toMatchObject({ items: ["apple", "fig", "pear"], selectedIndex: 2 });
  });

  test("bad arguments are readable errors", () => {
    const s = replaceItems(EMPTY_STRING_LIST, ["a"], w);
    expect(() => addItem(s, "two\nlines", w)).toThrow(/List.x: an item is one line/);
    expect(() => selectIndex(s, 3, w)).toThrow(/3 is not an index of the list \(0 to 0\)/);
    expect(() => selectItem(s, "q", w)).toThrow(/"q" is not in the list/);
  });
});
