import { expect, test } from "bun:test";
import { templateText, valueText } from "./value-text.ts";

test("valueText uses String coercion, including symbols", () => {
  expect(valueText(Symbol("value"))).toBe("Symbol(value)");
});

test("templateText preserves native interpolation behavior", () => {
  expect(templateText({ [Symbol.toPrimitive]: () => "custom" })).toBe("custom");
  expect(() => templateText(Symbol("value"))).toThrow(TypeError);
  const failure = new Error("coercion failed");
  expect(() =>
    templateText({
      [Symbol.toPrimitive]: () => {
        throw failure;
      },
    }),
  ).toThrow(failure);
});
