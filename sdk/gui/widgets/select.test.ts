import { expect, test } from "bun:test";
import { signal } from "../reactive.ts";
import { RSelect } from "./select.ts";

test("Select binds a non-first value into its custom trigger and visible label", () => {
  const value = signal("second");
  const select = new RSelect([
    { value: "first", label: "First" },
    { value: "second", label: "Second" },
  ]).bindValue(value);

  expect(select.getValue()).toBe("second");
  expect(select.snapshot().children).toMatchObject([
    { kind: "text-run", state: { content: { text: "Second" } } },
    {
      kind: "text-run",
      state: { paint: { maskImage: expect.stringContaining("chevron-down-2.svg") } },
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
  const select = new RSelect([{ value: "first", label: "First" }])
    .subtleCaret()
    .popupStyle("context")
    .disabled();

  expect(select.snapshot()).toMatchObject({
    state: {
      paint: { opacity: 0.55, cursor: "default", pointerEvents: "none" },
      semantics: { disabled: true, focusable: false, tabIndex: -1 },
    },
    children: [
      { state: { content: { text: "First" } } },
      {
        state: {
          layout: {
            right: { unit: "px", value: 6 },
            width: { unit: "px", value: 11 },
            height: { unit: "px", value: 11 },
          },
          paint: {
            maskImage: expect.stringContaining("chevron-down.svg"),
            opacity: 1,
          },
        },
      },
    ],
  });
});
