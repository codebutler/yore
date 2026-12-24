import { expect, test } from "bun:test";
import { movedOffset } from "./moved-offset.ts";

const before = "first line\nsecond line\nthird line\n";
/** Where the letter now stands that was behind `letters` in `before`. */
const behind = (text: string, letters: string) => text.indexOf(letters) + letters.length;
const moved = (after: string, letters: string) =>
  movedOffset(before, after, behind(before, letters));

test("a place moves with what came in before it, and not with what came in behind it", () => {
  const above = `new\n${before}`;
  expect(moved(above, "second")).toBe(behind(above, "second"));
  const below = `${before}new\n`;
  expect(moved(below, "second")).toBe(behind(before, "second"));
  const gone = before.slice("first line\n".length);
  expect(moved(gone, "second")).toBe(behind(gone, "second"));
});

test("what came in exactly at the place comes after it", () => {
  expect(movedOffset("ab", "aXYb", 1)).toBe(1);
  expect(movedOffset("ab", "abXY", 2)).toBe(2);
});

test("changed on both sides, the letters beside the place say where it is", () => {
  const after = "a first line\nsecond line\nthird line, longer\n";
  expect(moved(after, "second li")).toBe(behind(after, "second li"));
});

test("a place whose text is gone stays inside the text", () => {
  expect(movedOffset("abcdefgh", "xy", 5)).toBe(2);
  expect(movedOffset("abc", "", 3)).toBe(0);
  expect(movedOffset("", "abc", 0)).toBe(0);
  expect(movedOffset("ab", "ab", 9)).toBe(2);
});
