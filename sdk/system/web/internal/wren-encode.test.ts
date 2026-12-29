import { expect, test } from "bun:test";
import { wrenKeysVals, wrenPrime, wrenStrExpr, wrenValueExpr } from "./wren-encode.ts";

test("text becomes one literal, and nothing in it is code", () => {
  expect(wrenStrExpr("hi")).toBe('"hi"');
  expect(wrenStrExpr("")).toBe('""');
  expect(wrenStrExpr("%(7*7)")).toBe('"\\%(7*7)"');
  expect(wrenStrExpr('he said "hi"\nbye \\ end')).toBe('"he said \\"hi\\"\\nbye \\\\ end"');
  expect(wrenStrExpr("a\u{1f600}")).toBe('"a\u{1f600}"');
});

test("half a surrogate pair is the replacement character", () => {
  expect(wrenStrExpr("x\ud800y\udc00")).toBe('"x\ufffdy\ufffd"');
});

test("finite numbers and booleans stay literals; null is null", () => {
  expect(wrenValueExpr(42)).toBe("42");
  expect(wrenValueExpr(0)).toBe("0");
  expect(wrenValueExpr(true)).toBe("true");
  expect(wrenValueExpr(false)).toBe("false");
  expect(wrenValueExpr(null)).toBe("null");
  expect(wrenValueExpr(undefined)).toBe("null");
  expect(wrenValueExpr(Infinity)).toBe('"Infinity"');
});

test("keys and values are lists of one length, the keys text like any other", () => {
  expect(wrenKeysVals({ hits: 3, name: "bob" })).toEqual({
    keys: '["hits","name"]',
    vals: '[3,"bob"]',
  });
  expect(wrenKeysVals({ "%(x)": 1 }).keys).toBe('["\\%(x)"]');
  expect(wrenKeysVals(null)).toEqual({ keys: "[]", vals: "[]" });
});

test("a large object is given in parts", () => {
  expect(wrenPrime("Store", {})).toBe("");
  expect(wrenPrime("Store", { a: 1 })).toBe('Fn.new { Store.prime(["a"], [1]) }.call()\n');
  const many = Object.fromEntries(Array.from({ length: 2500 }, (_, i) => [`k${String(i)}`, i]));
  expect(wrenPrime("Store", many).split("\n")).toHaveLength(4);
});
