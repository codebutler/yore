import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { Select } from "./select.ts";

test("Select binds a non-first value into its custom trigger and visible label", () => {
  const value = signal("second");
  const select = new Select([
    { value: "first", label: "First" },
    { value: "second", label: "Second" },
  ]).bindValue(value);

  expect(select.getValue()).toBe("second");
  expect(select.snapshot().children).toMatchObject([
    { kind: "text", state: { content: { text: "Second", textStyle: "inline" } } },
    {
      kind: "icon",
      state: { content: { icon: "chevron-down-2" } },
    },
  ]);

  value.set("first");
  expect(select.getValue()).toBe("first");
  expect(select.snapshot()).toMatchObject({
    kind: "box",
    state: {
      paint: { recipe: "select" },
      semantics: { role: "button", focusable: true, tabIndex: 0, expanded: false },
      interactions: { keyboard: true, press: true },
    },
    children: [{ state: { content: { text: "First" } } }, {}],
  });
});

test("Select preserves its subtle caret and disabled trigger contracts", () => {
  const select = new Select([{ value: "first", label: "First" }])
    .subtleCaret()
    .popupStyle("context")
    .enabled(false);

  expect(select.snapshot()).toMatchObject({
    state: {
      layout: { mode: "row", align: "center" },
      paint: { opacity: 0.55, cursor: "default", pointerEvents: "none" },
      semantics: { disabled: true, focusable: false, tabIndex: -1 },
    },
    children: [
      {
        state: {
          layout: { grow: 1, minWidth: { unit: "px", value: 0 } },
          content: { text: "First" },
        },
      },
      {
        state: {
          layout: {
            grow: 0,
            shrink: 0,
            width: { unit: "px", value: 11 },
            height: { unit: "px", value: 11 },
          },
          paint: {
            opacity: 1,
          },
          content: { icon: "chevron-down" },
        },
      },
    ],
  });
});
