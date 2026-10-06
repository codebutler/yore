import { expect, test } from "bun:test";
import { findMatches, snippet } from "./occurrences.ts";

test("findMatches finds non-overlapping, case-insensitive occurrences", () => {
  expect(findMatches("the cat sat on the mat", "the")).toEqual([0, 15]);
  expect(findMatches("AbAbAb", "ab")).toEqual([0, 2, 4]);
  expect(findMatches("aaaa", "aa")).toEqual([0, 2]); // non-overlapping
  expect(findMatches("nothing here", "xyz")).toEqual([]);
  expect(findMatches("", "x")).toEqual([]);
  expect(findMatches("x", "")).toEqual([]);
});

test("snippet windows the match with ellipses", () => {
  const text = "a".repeat(50) + "NEEDLE" + "b".repeat(50);
  const s = snippet(text, 50, 6, 10);
  expect(s.match).toBe("NEEDLE");
  expect(s.before.startsWith("…")).toBe(true);
  expect(s.after.endsWith("…")).toBe(true);
});

test("snippet without truncation omits ellipses", () => {
  const s = snippet("hello world", 6, 5, 32);
  expect(s.before).toBe("hello ");
  expect(s.match).toBe("world");
  expect(s.after).toBe("");
});

test("snippet collapses whitespace runs", () => {
  expect(snippet("one\n\n  two three", 7, 3, 32)).toEqual({
    before: "one ",
    match: "two",
    after: " three",
  });
});
