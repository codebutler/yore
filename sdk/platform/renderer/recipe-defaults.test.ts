import { expect, test } from "bun:test";
import {
  INPUT_DEFAULTS,
  RECIPE_DEFAULTS,
  TEXT_AREA_DEFAULTS,
  recipeDefaults,
  resolveWidgetStyle,
} from "./widget-defaults.ts";
import type { PaintRecipe } from "./types.ts";

test("every recipe with a look outside plain DOM structure has typed defaults", () => {
  const typed: PaintRecipe[] = [
    "input",
    "select",
    "listbox",
    "taskbar-start",
    "throbber",
    "link",
    "window",
    "list-row",
  ];
  for (const recipe of typed) expect(RECIPE_DEFAULTS[recipe]).toBeDefined();
});

test("a multi-line field's input recipe is the text area's", () => {
  expect(recipeDefaults("input")).toBe(INPUT_DEFAULTS);
  expect(recipeDefaults("input", true)).toBe(TEXT_AREA_DEFAULTS);
  expect(resolveWidgetStyle({}, { recipe: "input" }, { multiline: true }).layout.height).toEqual({
    unit: "auto",
  });
});

test("fields ring on any focus; a select rings while focus is inside it", () => {
  expect(resolveWidgetStyle({}, { recipe: "input" }, { focused: true }).paint.border).toEqual(
    INPUT_DEFAULTS.focused.border,
  );
  expect(resolveWidgetStyle({}, { recipe: "input" }).paint.border?.color).toEqual({
    token: "accent",
    opacity: 0.4,
  });
  expect(
    resolveWidgetStyle({}, { recipe: "select" }, { focusWithin: true }).paint.outline,
  ).toMatchObject({ width: 1, offset: -1 });
});

test("the Start button paints its own wash and holds while pressed", () => {
  expect(resolveWidgetStyle({}, { recipe: "taskbar-start" }).paint.background).toEqual({
    token: "start",
  });
  expect(
    resolveWidgetStyle({}, { recipe: "taskbar-start" }, { semanticPressed: true }).paint.background,
  ).toEqual({ token: "accent", opacity: 0.18 });
});
