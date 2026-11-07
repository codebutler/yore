import { expect, test } from "bun:test";
import { focusRingOutline } from "./focus-ring.ts";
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
    "paper-window",
    "ruled-note",
    "empty-state",
    "icon-grid",
    "icon-grid-tile",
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

test("fields ring on keyboard-visible focus; a select rings while it is inside", () => {
  // Both renderers report a text field's focus as visible: a caret is always worth showing.
  for (const multiline of [false, true]) {
    for (const paint of [
      { recipe: "input" as const },
      { recipe: "input" as const, border: { width: 2, color: { token: "foreground" as const } } },
    ]) {
      expect(resolveWidgetStyle({}, paint, { multiline, focused: true }).paint.border).toEqual(
        resolveWidgetStyle({}, paint, { multiline }).paint.border,
      );
    }
  }
  expect(resolveWidgetStyle({}, { recipe: "input" }).paint.border?.color).toEqual({
    token: "accent",
    opacity: 0.4,
  });
  expect(
    resolveWidgetStyle({}, { recipe: "select" }, { focusWithin: true, focusWithinVisible: true })
      .paint.outline,
  ).toEqual(focusRingOutline("inside", { border: INPUT_DEFAULTS.paint.border }));
  // Every field wears the desktop's focus ring inside its border.
  expect(
    resolveWidgetStyle({}, { recipe: "input" }, { focused: true, focusVisible: true }).paint
      .outline,
  ).toMatchObject({
    pattern: "dashed",
    offset: -3,
  });
});

test("the Start button paints its own wash and holds while pressed", () => {
  expect(resolveWidgetStyle({}, { recipe: "taskbar-start" }).paint.background).toEqual({
    token: "start",
  });
  expect(
    resolveWidgetStyle({}, { recipe: "taskbar-start" }, { semanticPressed: true }).paint.background,
  ).toEqual({ token: "accent", opacity: 0.18 });
});

test("a drop target's ring sits under its recipe, and the recipe refines it", () => {
  // Any drop target: the inset accent ring.
  expect(resolveWidgetStyle({}, {}, { fileDropActive: true }).paint.outline).toMatchObject({
    offset: -1,
  });
  // A recipe's own base paint wins over the ring (a field's outline: none).
  expect(resolveWidgetStyle({}, { recipe: "input" }, { fileDropActive: true }).paint.outline).toBe(
    "none",
  );
  // A tile's drop look wins over its selection.
  const tile = resolveWidgetStyle(
    {},
    { recipe: "icon-grid-tile" },
    { semanticSelected: true, fileDropActive: true },
  ).paint;
  expect(tile.background).toEqual({ token: "accent", opacity: 0.28 });
  expect(tile.outline).toMatchObject({ pattern: "solid", offset: 0 });
});
