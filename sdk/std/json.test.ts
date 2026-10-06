import { expect, test } from "bun:test";
import { parse, stringify } from "./json.ts";

test("parse and stringify round-trip what JSON carries", () => {
  const value = { size: 14, tags: ["a", null, true], nested: { x: 1.5 } };
  expect(parse(stringify(value))).toEqual(value);
  expect(stringify([1, "two"])).toBe('[1,"two"]');
});

test("text that is not JSON throws", () => {
  expect(() => parse("{nope}")).toThrow(SyntaxError);
});
