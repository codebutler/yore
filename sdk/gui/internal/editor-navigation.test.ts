import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { editorLineDestination } from "./editor-navigation.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

const modifiers = { meta: true, ctrl: false, alt: true, shift: false };
const open: EditingInput = { type: "key", key: "g", platform: "mac", modifiers };

test("line navigation resolves absolute, relative, percentage and column syntax", () => {
  for (const [value, line, column] of [
    ["5", 5, 0],
    ["+3:2", 7, 2],
    ["-9", 1, 0],
    ["50%", 10, 0],
    ["+25:3%", 9, 3],
    ["-50%", 1, 0],
    [":2", 4, 2],
    ["", 4, 0],
    ["999", 20, 0],
    ["0", 1, 0],
  ] as const)
    expect(editorLineDestination(value, 4, 20)).toEqual({ line, column });
  for (const value of ["one", "1.5", "1:", "2:-1", " 2", "2 ", "1\n2"])
    expect(editorLineDestination(value, 4, 20)).toBeNull();
});

test("go to line accepts a toolkit field value, navigates read-only and preserves undo", () => {
  const session = new TextEditingSession("one\r\ntwo\n😀 last");
  const apply = (input: EditingInput) => session.apply({ input }, true, { code: true });
  const opened = apply(open);
  expect(opened.goToLine?.text).toBe("1");
  const submitted = apply({
    type: "go-to-line",
    action: "submit",
    text: "3:2",
    revision: requiredFixtureValue(
      opened.goToLine,
      "go to line accepts a toolkit field value, navigates read-only and preserves undo requires opened.goToLine",
    ).revision,
  });
  expect(submitted.goToLine).toBeNull();
  expect(submitted.state.selection).toEqual({ anchor: 11, focus: 11 });
  expect(submitted.changed).toBe(false);
  expect(apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
    type: "boolean",
    value: false,
  });
  apply(open);
  expect(apply({ type: "go-to-line", action: "submit", text: "bad" }).state.selection).toEqual(
    submitted.state.selection,
  );
  session.dispose();
});

test("retired navigation submissions cannot navigate a reopened field", () => {
  const session = new TextEditingSession("one\ntwo\nthree");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  const old = requiredFixtureValue(
    apply(open).goToLine,
    "retired navigation submissions cannot navigate a reopened field requires apply(open).goToLine",
  ).revision;
  apply({ type: "go-to-line", action: "close", revision: old });
  const current = requiredFixtureValue(
    apply(open).goToLine,
    "retired navigation submissions cannot navigate a reopened field requires apply(open).goToLine",
  ).revision;
  expect(current).not.toBe(old);
  expect(apply({ type: "go-to-line", revision: old, action: "submit", text: "3" }).handled).toBe(
    false,
  );
  expect(apply({ type: "read" }).goToLine).toEqual({ text: "1", revision: current });
  expect(apply({ type: "read" }).state.selection.focus).toBe(0);
  expect(
    apply({ type: "go-to-line", revision: current, action: "submit", text: "3" }).state.selection
      .focus,
  ).toBe(8);
  session.dispose();
});
