import { expect, test } from "bun:test";
import { nowPart } from "./run-bridge.ts";
import {
  LIBRARY_CLASSES,
  PRELUDE_CLASS_NAMES,
  browserLibraries,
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
  expect(names).toContain("event:NameText_KeyDown(keyCode, shift)");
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
    "Program",
    "Printer",
    "Screen",
    "Now",
    "Keys",
    "Modifiers",
    "Mouse",
    "Color",
    "Align",
    "DragEvent",
  ]);
});

test("the Object Browser's libraries: project, Wrench, Wren, apps", () => {
  const libs = browserLibraries(
    {
      title: "Demo",
      forms: [
        { name: "Form1", controls: [{ name: "Go", type: "button" }] },
        { name: "Detail", controls: [{ name: "Ok", type: "button" }] },
      ],
    },
    [
      { name: "Time", members: [{ name: "sleep", kind: "method", detail: "static sleep(ms)" }] },
      {
        name: "Mail",
        detail: "Mail",
        members: [{ name: "send", kind: "method", detail: "Send a message." }],
      },
    ],
    new Set(["Mail"]),
  );
  expect(libs.map((l) => l.id)).toEqual(["project", "wrench", "wren", "apps"]);
  expect(libs[0]!.label).toBe("Demo");
  expect(libs[0]!.classes.map((c) => c.name)).toEqual(["Me", "Forms", "Go", "Ok"]);
  expect(libs[0]!.classes[1]!.members.map((m) => m.signature)).toEqual([
    "Forms.Form1",
    "Forms.Detail",
  ]);
  expect(libs[2]!.classes.map((c) => c.name)).toEqual(["Time"]);
  const send = libs[3]!.classes[0]!.members[0]!;
  // A registry description becomes the member's description, not its signature.
  expect([send.signature, send.description]).toEqual(["send", "Send a message."]);
});
