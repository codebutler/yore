import { expect, test } from "bun:test";
import { hostBoolean, hostNumber, hostRecord, hostString, hostStringJson } from "./host-input.ts";

test("Buzz host preserves original chat strings without normalization", () => {
  for (const text of ["", "  hello\n", "é\u0000😀", "%(not interpolation)"]) {
    expect(hostStringJson(JSON.stringify(text))).toBe(text);
    expect(hostString(hostRecord(JSON.stringify({ text })).text)).toBe(text);
  }
});

test("Buzz host rejects non-string Printable wire payloads", () => {
  for (const value of [42, false, null, [], {}, ["hello"]]) {
    expect(() => hostString(value)).toThrow(TypeError);
    expect(() => hostStringJson(JSON.stringify(value))).toThrow(TypeError);
  }
  expect(() => hostString(undefined)).toThrow(TypeError);
  expect(() => hostString(hostRecord("{}").text)).toThrow(TypeError);
});

test("Buzz host validates the declared object, numeric and boolean fields", () => {
  expect(hostRecord('{"value":null,"nested":[1,false]}')).toEqual({
    value: null,
    nested: [1, false],
  });
  for (const json of ["null", "[]", "1", '"object"', "true"]) {
    expect(() => hostRecord(json)).toThrow(TypeError);
  }
  expect(() => hostRecord("not JSON")).toThrow(SyntaxError);
  expect(hostNumber(0)).toBe(0);
  expect(hostNumber(-1.25)).toBe(-1.25);
  expect(hostBoolean(false)).toBe(false);
  expect(hostBoolean(true)).toBe(true);
  expect(() => hostNumber("5")).toThrow(TypeError);
  expect(() => hostBoolean(1)).toThrow(TypeError);
});
