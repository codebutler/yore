import { expect, test } from "bun:test";
import { signal } from "../reactive.ts";
import { RSelect } from "./select.ts";

test("Select binds a non-first value into its native control and visible label", () => {
  const value = signal("second");
  const select = new RSelect([
    { value: "first", label: "First" },
    { value: "second", label: "Second" },
  ]).bindValue(value);

  expect(select.getValue()).toBe("second");
  expect(select.snapshot().children).toMatchObject([
    { kind: "select", state: { control: { value: "second" } } },
    { kind: "text-run", state: { content: { text: "Second" } } },
    {
      kind: "text-run",
      state: { paint: { maskImage: expect.stringContaining("chevron-down-2.svg") } },
    },
  ]);

  value.set("first");
  expect(select.getValue()).toBe("first");
  expect(select.snapshot().children[1].state.content.text).toBe("First");
});
