import { expect, test } from "bun:test";
import {
  FELT_PAINT,
  INPUT_DEFAULTS,
  LCD_BUTTON_DEFAULTS,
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
    "card-table-scene",
    "card-table-felt",
    "card-pile",
    "card-pile-clear",
    "playing-card",
    "playing-card-back",
    "card-status",
    "lcd-device-shell",
    "lcd-bezel",
    "lcd-glow",
    "lcd-button",
    "lcd-brand",
    "link",
    "window",
    "list-row",
    "scroll-region",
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

test("an LCD button's hover clears its highlight; a press sinks it and swaps its shadows", () => {
  const hover = resolveWidgetStyle({}, { recipe: "lcd-button" }, { hovered: true }).paint;
  expect(hover.backgroundLayers).toEqual([]);
  const pressed = resolveWidgetStyle({}, { recipe: "lcd-button" }, { pressed: true }).paint;
  expect(pressed.transform).toEqual({ translateY: 1 });
  expect(pressed.shadows).toEqual(LCD_BUTTON_DEFAULTS.paint.states.pressed.shadows);
  const disabled = resolveWidgetStyle(
    {},
    { recipe: "lcd-button" },
    { enabled: false, pressed: true },
  ).paint;
  expect(disabled.transform).toBeUndefined();
});

test("the felt texture paints the card table's felt", () => {
  const paint = resolveWidgetStyle({}, { texture: "felt" }).paint;
  expect(paint.texture).toBeUndefined();
  expect(paint.backgroundLayers).toEqual(FELT_PAINT.backgroundLayers);
  expect(paint.background).toEqual(FELT_PAINT.background);
});
