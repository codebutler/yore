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

test("a control class lists its props, methods and events with arguments", () => {
  const text = controlClass("textbox", "NameText");
  const names = text.members.map((m) => `${m.kind}:${m.signature}`);
  expect(names).toContain("property:text");
  // One move, its optional width and height as the longer arities.
  expect(names).toContain("method:move(left, top)");
  expect(names).toContain("method:move(left, top, width, height)");
  expect(names).toContain("event:NameText_KeyDown(e)");
  expect(names).toContain("event:NameText_Change()");
  expect(names).toContain("method:onKeyDown(fn)");
  expect(names).toContain("method:bringToFront()");
  // Made at run time; taken off its form.
  expect(names).toContain("method:new()");
  expect(names).toContain("method:remove()");
  expect(names).not.toContain("method:zOrder(position)");
  expect(names.some((n) => n.includes("KeyPress"))).toBe(false);
  // A list's items and selection.
  const list = controlClass("listbox").members.map((m) => m.name);
  expect(list).toEqual(expect.arrayContaining(["items", "selectedIndex", "selected"]));
  expect(list).not.toContain("addItem");
  // Plumbing is never documented.
  expect(list).not.toContain("listOp_");
  expect(list).not.toContain("tagText_");
  // A Font is one value, not five properties.
  const font = controlClass("label").members.filter((m) => m.name.startsWith("font"));
  expect(font.map((m) => m.name)).toEqual(["font"]);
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
    "Color",
    "Align",
    "DragEvent",
  ]);
});
