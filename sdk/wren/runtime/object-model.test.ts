import { expect, test } from "bun:test";
import { controlClass, libraryClasses, wrenchClasses } from "./object-model.ts";
import { PRELUDE_CLASS_NAMES } from "./prelude.ts";
import { RESERVED_NAMES } from "./form-model.ts";

test("every class and member is documented", () => {
  for (const cls of wrenchClasses()) {
    expect(cls.description.length).toBeGreaterThan(0);
    for (const m of cls.members) expect(`${cls.name}.${m.name}:${m.description}`).not.toMatch(/:$/);
  }
});

test("a control class is its widget's generated class", () => {
  const text = controlClass("Input", "NameText");
  const names = text.members.map((m) => `${m.kind}:${m.signature}`);
  expect(names).toContain("property:value");
  expect(names).toContain("method:move(x, y, width, height)");
  expect(names).toContain("method:bringToFront()");
  // A Font is one value, not five properties.
  const font = controlClass("Label").members.filter((m) => m.name.startsWith("font"));
  expect([...new Set(font.map((m) => m.name))]).toEqual(["font"]);
});

test("the prelude's classes are reserved names", () => {
  for (const name of PRELUDE_CLASS_NAMES) expect(RESERVED_NAMES.has(name)).toBe(true);
  expect(libraryClasses().map((c) => c.name)).toEqual([
    "Event",
    "KeyEvent",
    "MouseEvent",
    "Program",
    "Printer",
    "PrintDocument",
    "Screen",
    "DragEvent",
  ]);
});
