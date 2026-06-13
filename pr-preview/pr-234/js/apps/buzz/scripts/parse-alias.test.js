// @ts-nocheck
import { test, expect } from "bun:test";
import { parseAlias } from "./parse-alias.js";

test("non-slash text returns null", () => {
  expect(parseAlias("hello world")).toBeNull();
  expect(parseAlias("")).toBeNull();
  expect(parseAlias("  /foo")).toBeNull(); // leading whitespace = not an alias
});

test("non-string returns null", () => {
  expect(parseAlias(null)).toBeNull();
  expect(parseAlias(undefined)).toBeNull();
  expect(parseAlias(42)).toBeNull();
});

test("bare slash returns null", () => {
  expect(parseAlias("/")).toBeNull();
  expect(parseAlias("/   ")).toBeNull();
});

test("name with no args", () => {
  expect(parseAlias("/slap")).toEqual({ name: "slap", args: [] });
});

test("name with args", () => {
  expect(parseAlias("/slap eric")).toEqual({ name: "slap", args: ["eric"] });
  expect(parseAlias("/roll 2d6")).toEqual({ name: "roll", args: ["2d6"] });
  expect(parseAlias("/8ball will it work")).toEqual({
    name: "8ball",
    args: ["will", "it", "work"],
  });
});

test("collapses internal whitespace runs", () => {
  expect(parseAlias("/foo   a    b")).toEqual({ name: "foo", args: ["a", "b"] });
  expect(parseAlias("/foo\ta\tb")).toEqual({ name: "foo", args: ["a", "b"] });
});

test("trims trailing whitespace", () => {
  expect(parseAlias("/foo a b   ")).toEqual({ name: "foo", args: ["a", "b"] });
});
