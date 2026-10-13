import { expect, test } from "bun:test";
import { wordAround } from "./word-boundary.ts";

test("the word around a caret offset, from either side", () => {
  expect(wordAround("hello world", 0)).toBe("hello");
  expect(wordAround("hello world", 5)).toBe("hello");
  expect(wordAround("hello world", 6)).toBe("world");
  expect(wordAround("hello world", 11)).toBe("world");
});

test("apostrophes and hyphens join a word but are trimmed at its edges", () => {
  expect(wordAround("it's well-known", 1)).toBe("it's");
  expect(wordAround("it's well-known", 9)).toBe("well-known");
  expect(wordAround("'quoted'", 3)).toBe("quoted");
});

test("nothing word-shaped reads as empty", () => {
  expect(wordAround("42 + 7", 1)).toBe("");
  expect(wordAround("", 0)).toBe("");
  expect(wordAround("a  b", 2)).toBe("");
});
