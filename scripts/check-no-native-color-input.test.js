import { expect, test } from "bun:test";
import { matchesNativeColorInput } from "./check-no-native-color-input.mjs";

test("the native color gate matches markup, object fields, and DOM assignments", () => {
  expect(matchesNativeColorInput('element.type = "color"')).toBe(true);
  expect(matchesNativeColorInput("element.type = 'color'")).toBe(true);
  expect(matchesNativeColorInput('type: "color"')).toBe(true);
  expect(matchesNativeColorInput('<input type="color">')).toBe(true);
  expect(matchesNativeColorInput('input.type("color")')).toBe(true);
  expect(matchesNativeColorInput('setAttribute("type", "color")')).toBe(true);
  expect(matchesNativeColorInput('element.type = "text"')).toBe(false);
  expect(matchesNativeColorInput('// element.type = "color"')).toBe(false);
  expect(matchesNativeColorInput(' * type="color" stays retired')).toBe(false);
});

test("CSS selectors can theme guest controls without permitting desktop creation", () => {
  expect(matchesNativeColorInput('input[type="color"] { border-radius: 0; }')).toBe(false);
  expect(matchesNativeColorInput("input[ type = 'color' ]:disabled { opacity: .4; }")).toBe(false);
  expect(matchesNativeColorInput('querySelector(\'input[type="color"]\').type = "color"')).toBe(
    true,
  );
  expect(matchesNativeColorInput('<input type="color" data-selector=\'[type="color"]\'>')).toBe(
    true,
  );
});
