import { expect, test } from "bun:test";
import { builtinPosition, parseBuiltinPositions } from "./builtin-positions.ts";

test("position updates retain unrelated stored metadata", () => {
  const positions = parseBuiltinPositions('{"older-icon":{"x":1,"y":2,"label":"old"},"version":3}');
  positions["yore-pc"] = { x: 40, y: 80 };
  expect(JSON.stringify(positions)).toBe(
    '{"older-icon":{"x":1,"y":2,"label":"old"},"version":3,"yore-pc":{"x":40,"y":80}}',
  );
  expect(builtinPosition(positions["older-icon"])).toEqual({ x: 1, y: 2 });
});

test("malformed saved positions fall back to automatic layout", () => {
  for (const value of [null, undefined, false, 5, "x", {}, { x: "1", y: 2 }, { x: 1 }]) {
    expect(builtinPosition(value)).toBeNull();
  }
  expect(builtinPosition({ x: 0, y: -2 })).toEqual({ x: 0, y: -2 });
  for (const value of ["null", "5", "[]", '"text"']) {
    expect(parseBuiltinPositions(value)).toEqual({});
  }
  expect(() => parseBuiltinPositions("{")).toThrow();
});
