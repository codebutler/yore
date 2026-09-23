import { expect, test } from "bun:test";
import { nowPart } from "./run-bridge.ts";
import {
  LIBRARY_CLASSES,
  PRELUDE_CLASS_NAMES,
  controlClass,
  wrenchClasses,
} from "./object-model.ts";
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
  expect(names).toContain("method:move(left, top, width, height)");
  expect(names).toContain("event:NameText_KeyDown(e)");
  expect(names).toContain("event:NameText_Change()");
  expect(names).toContain("method:onKeyDown(fn)");
  expect(names).toContain("method:bringToFront()");
  expect(names).not.toContain("method:zOrder(position)");
  expect(names.some((n) => n.includes("KeyPress"))).toBe(false);
  // A list's items and selection.
  const list = controlClass("listbox").members.map((m) => m.name);
  expect(list).toEqual(expect.arrayContaining(["items", "selectedIndex", "selected"]));
  expect(list).not.toContain("addItem");
  // Components have no geometry methods.
  expect(controlClass("timer").members.some((m) => m.name === "move")).toBe(false);
  expect(controlClass("timer").group).toBe("component");
});

test("Now reads the local date and time", () => {
  const at = new Date(2003, 8, 23, 10, 8, 30).getTime();
  expect(
    ["year", "month", "day", "weekday", "hour", "minute", "second"].map((p) => nowPart(p, at)),
  ).toEqual([2003, 9, 23, 3, 10, 8, 30]);
  expect(() => nowPart("fortnight", at)).toThrow(/Now has no member/);
});

test("the prelude's classes are reserved names", () => {
  for (const name of PRELUDE_CLASS_NAMES) expect(RESERVED_NAMES.has(name)).toBe(true);
  expect(LIBRARY_CLASSES.map((c) => c.name)).toEqual([
    "MsgBox",
    "InputBox",
    "Event",
    "KeyEvent",
    "MouseEvent",
    "Program",
    "Printer",
    "Screen",
    "Now",
    "Color",
    "Align",
    "DragEvent",
  ]);
});
