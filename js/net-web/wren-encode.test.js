// @ts-nocheck
import { test, expect } from "bun:test";
import { wrenStrExpr, wrenValueExpr, wrenKeysVals } from "./wren-encode.js";

test("strings encode as code-point lists, never literals", () => {
  expect(wrenStrExpr("hi")).toBe("Dec.s([104,105])");
  expect(wrenStrExpr("")).toBe("Dec.s([])");
});

test("a bare % never appears as a literal (interpolation-injection guard)", () => {
  // '%' is code point 37. The output must carry it as a number, not a
  // string literal that Wren would parse as `%( … )`.
  const out = wrenStrExpr("%(7*7)");
  expect(out).toBe("Dec.s([37,40,55,42,55,41])");
  expect(out).not.toContain('"');
  expect(out).not.toContain("%");
});

test("quotes, backslashes, newlines survive without escaping pitfalls", () => {
  const s = 'he said "hi"\nbye \\ end';
  const out = wrenStrExpr(s);
  // Round-trips by construction: every char becomes its code point.
  const codes = out.slice("Dec.s([".length, -2).split(",").map(Number);
  expect(String.fromCodePoint(...codes)).toBe(s);
});

test("astral / multibyte characters use full code points", () => {
  const out = wrenStrExpr("a😀");
  expect(out).toBe("Dec.s([97,128512])");
});

test("finite numbers and booleans stay literals; null is null", () => {
  expect(wrenValueExpr(42)).toBe("42");
  expect(wrenValueExpr(0)).toBe("0");
  expect(wrenValueExpr(true)).toBe("true");
  expect(wrenValueExpr(false)).toBe("false");
  expect(wrenValueExpr(null)).toBe("null");
  expect(wrenValueExpr(undefined)).toBe("null");
});

test("non-finite numbers fall back to the safe string path", () => {
  expect(wrenValueExpr(Infinity)).toBe("Dec.s([73,110,102,105,110,105,116,121])");
  expect(wrenValueExpr(NaN)).toBe("Dec.s([78,97,78])");
});

test("keys/vals produce equal-length parallel lists", () => {
  const { keys, vals } = wrenKeysVals({ hits: 3, name: "bob" });
  expect(keys).toBe("[Dec.s([104,105,116,115]),Dec.s([110,97,109,101])]");
  expect(vals).toBe("[3,Dec.s([98,111,98])]");
});

test("empty object → empty lists", () => {
  expect(wrenKeysVals({})).toEqual({ keys: "[]", vals: "[]" });
  expect(wrenKeysVals(null)).toEqual({ keys: "[]", vals: "[]" });
});

test("untrusted keys are also code-point encoded", () => {
  // A query-param name carrying a % must not leak into a literal either.
  const { keys } = wrenKeysVals({ "%(x)": 1 });
  expect(keys).not.toContain("%");
  expect(keys).not.toContain('"');
});
