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

test("go to line edits a separate field, supports read-only navigation and preserves document undo", () => {
  const session = new TextEditingSession("one\r\ntwo\n😀 last");
  const apply = (input: EditingInput) => session.apply({ input }, true, { code: true });
  const opened = apply(open);
  expect(opened.goToLine?.document).toBe("1");
  expect(opened.goToLine?.state.selection).toEqual({ anchor: 0, focus: 1 });
  expect(apply({ type: "text", text: "3:2" }).document).toBe("one\r\ntwo\n😀 last");
  const submitted = apply({
    type: "key",
    key: "Enter",
    modifiers: { ...modifiers, meta: false, alt: false },
  });
  expect(submitted.goToLine).toBeNull();
  expect(submitted.state.selection).toEqual({ anchor: 11, focus: 11 });
  expect(submitted.changed).toBe(false);
  expect(apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
    type: "boolean",
    value: false,
  });
  apply(open);
  apply({ type: "text", text: "bad" });
  expect(apply({ type: "go-to-line", action: "submit" }).state.selection).toEqual(
    submitted.state.selection,
  );
  session.dispose();
});

test("navigation composition never submits provisional text and close retires the field", () => {
  const session = new TextEditingSession("one\ntwo\nthree");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  apply(open);
  const pending = apply({ type: "preedit", text: "3", start: 1, length: 0 });
  expect(pending.goToLine?.document).toBe("1");
  expect(pending.goToLine?.state.composing).not.toBeNull();
  expect(apply({ type: "go-to-line", action: "submit" }).goToLine).not.toBeNull();
  apply({ type: "text", text: "3" });
  expect(apply({ type: "go-to-line", action: "submit" }).state.selection.focus).toBe(8);
  apply(open);
  const revision = apply(open).goToLine!.revision;
  expect(revision).toBeGreaterThan(pending.goToLine!.revision);
  apply({ type: "go-to-line", action: "close" });
  expect(apply({ type: "line-field", input: { type: "text", text: "stale" } }).handled).toBe(false);
  expect(apply({ type: "read" }).document).toBe("one\ntwo\nthree");
  session.dispose();
});

test("retired navigation callbacks cannot edit or submit a reopened field", () => {
  const session = new TextEditingSession("one\ntwo\nthree");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  const old = apply(open).goToLine!.session;
  apply({ type: "go-to-line", action: "close", session: old });
  const current = apply(open).goToLine!.session;
  expect(current).not.toBe(old);
  expect(
    apply({ type: "line-field", session: old, input: { type: "text", text: "3" } }).handled,
  ).toBe(false);
  expect(apply({ type: "go-to-line", session: old, action: "submit" }).handled).toBe(false);
  expect(apply({ type: "read" }).goToLine?.document).toBe("1");
  expect(apply({ type: "read" }).goToLine?.session).toBe(current);
  expect(apply({ type: "read" }).state.selection.focus).toBe(0);
  session.dispose();
});
