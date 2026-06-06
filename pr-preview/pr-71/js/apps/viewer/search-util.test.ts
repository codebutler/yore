import { test, expect } from "bun:test";
import { findMatches, snippet } from "./search-util.ts";

test("findMatches finds all case-insensitive non-overlapping occurrences", () => {
  expect(findMatches("the cat sat on the mat", "the")).toEqual([0, 15]);
  expect(findMatches("ABCabcABC", "abc")).toEqual([0, 3, 6]);
  expect(findMatches("aaaa", "aa")).toEqual([0, 2]); // non-overlapping
  expect(findMatches("hello", "z")).toEqual([]);
  expect(findMatches("", "x")).toEqual([]);
  expect(findMatches("x", "")).toEqual([]);
});

test("snippet returns before/match/after with whitespace collapsed + ellipses", () => {
  const text = "Welcome to the Viewer application for reading documents.";
  const at = text.indexOf("Viewer");
  const s = snippet(text, at, "Viewer".length, 8);
  expect(s.match).toBe("Viewer");
  expect(s.before.endsWith("the ")).toBe(true);
  expect(s.before.startsWith("…")).toBe(true); // context cut at the front
  expect(s.after.endsWith("…")).toBe(true); // context cut at the back
});

test("snippet without cut omits the ellipses", () => {
  const s = snippet("Viewer here", 0, "Viewer".length, 32);
  expect(s.before).toBe("");
  expect(s.match).toBe("Viewer");
  expect(s.after).toBe(" here"); // whole tail fits within ctx
});
