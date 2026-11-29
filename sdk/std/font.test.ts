import { expect, test } from "bun:test";
import { Font } from "./font.ts";

test("foreign font values retain numeric coercion and literal-true style flags", () => {
  const value: unknown = Reflect.construct(Font, ["serif", "18", 1, true, "true"]);
  if (!(value instanceof Font)) throw new Error("Expected a Font constructor result");
  expect(value.size).toBe(18);
  expect(value.bold).toBe(false);
  expect(value.italic).toBe(true);
  expect(value.underline).toBe(false);
});

test("invalid foreign numeric conversion preserves its failure", () => {
  expect(() => {
    Reflect.construct(Font, ["serif", Symbol("size")]);
  }).toThrow(TypeError);
});
