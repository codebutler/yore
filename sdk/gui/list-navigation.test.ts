import { describe, expect, test } from "bun:test";
import { listNavigationIndex, listNavigationKey, listPageSize } from "./list-navigation.ts";

const plain = { shift: false, alt: false, ctrl: false, meta: false };

describe("list navigation", () => {
  test("owns plain navigation keys only", () => {
    expect(listNavigationKey({ key: "ArrowDown", modifiers: plain })).toBe("ArrowDown");
    expect(listNavigationKey({ key: "PageUp", modifiers: plain })).toBe("PageUp");
    expect(listNavigationKey({ key: "Enter", modifiers: plain })).toBeNull();
    expect(listNavigationKey({ key: "ArrowDown", modifiers: { ...plain, meta: true } })).toBeNull();
    expect(
      listNavigationKey({ key: "ArrowDown", modifiers: { ...plain, shift: true } }),
    ).toBeNull();
  });

  test("steps, clamps, and jumps", () => {
    expect(listNavigationIndex("ArrowDown", 1, 4)).toBe(2);
    expect(listNavigationIndex("ArrowDown", 3, 4)).toBe(3);
    expect(listNavigationIndex("ArrowUp", 0, 4)).toBe(0);
    expect(listNavigationIndex("Home", 2, 4)).toBe(0);
    expect(listNavigationIndex("End", 0, 4)).toBe(3);
    expect(listNavigationIndex("PageDown", 0, 10, 3)).toBe(3);
    expect(listNavigationIndex("PageDown", 8, 10, 3)).toBe(9);
    expect(listNavigationIndex("PageUp", 2, 10, 3)).toBe(0);
  });

  test("enters an unselected list from the end the key points at", () => {
    expect(listNavigationIndex("ArrowDown", -1, 4)).toBe(0);
    expect(listNavigationIndex("PageDown", -1, 4, 2)).toBe(0);
    expect(listNavigationIndex("ArrowUp", -1, 4)).toBe(3);
    expect(listNavigationIndex("End", -1, 4)).toBe(3);
    expect(listNavigationIndex("ArrowDown", -1, 0)).toBe(-1);
  });

  test("a page is the rows that fit, never less than one", () => {
    expect(listPageSize(200, 20)).toBe(10);
    expect(listPageSize(10, 20)).toBe(1);
    expect(listPageSize(0, 20)).toBe(1);
    expect(listPageSize(200, 0)).toBe(1);
  });
});
