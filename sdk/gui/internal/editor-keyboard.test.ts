import { expect, test } from "bun:test";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

const none = { shift: false, ctrl: false, meta: false, alt: false };
const fixture = (text: string) => {
  const session = new TextEditingSession(text);
  const apply = (input: EditingInput, readOnly = false) =>
    session.apply({ input }, readOnly, { code: true });
  return {
    apply,
    key: (key: string, mods = { ...none, ctrl: true }) =>
      apply({ type: "key", key, modifiers: mods, platform: "mac" }),
  };
};

test("macOS Control navigation differs from Command shortcuts and ignores wrapped row boundaries for A/E", () => {
  const { apply, key } = fixture("abc\r\ndefgh\r\nijk");
  apply({ type: "select", anchor: 8, focus: 8 });
  expect(key("a").state.selection.focus).toBe(5);
  expect(key("e").state.selection.focus).toBe(10);
  expect(key("b").state.selection.focus).toBe(9);
  expect(key("f").state.selection.focus).toBe(10);
  expect(key("a", { ...none, meta: true }).selections).toEqual([{ anchor: 0, focus: 15 }]);
  apply({ type: "select", anchor: 8, focus: 8 });
  const visual = [{ x: 40, up: 2, down: 14, start: 7, end: 9, pageUp: 0, pageDown: 15 }];
  expect(
    apply({ type: "key", key: "a", modifiers: { ...none, ctrl: true }, platform: "mac", visual })
      .state.selection.focus,
  ).toBe(5);
  expect(
    apply({ type: "key", key: "v", modifiers: { ...none, ctrl: true }, platform: "mac", visual })
      .state.selection.focus,
  ).toBe(15);
});

test("macOS Control deletion and transposition preserve graphemes, CRLF and undo", () => {
  const { apply, key } = fixture("abc\r\ndef");
  apply({ type: "select", anchor: 1, focus: 1 });
  expect(key("k").document).toBe("a\r\ndef");
  expect(key("k").document).toBe("adef");
  apply({ type: "command", action: { type: "undo" } });
  expect(key("h").document).toBe("\r\ndef");
  const transposed = fixture("ae\u0301👨‍👩‍👧‍👦b");
  transposed.apply({ type: "select", anchor: 3, focus: 3 });
  expect(transposed.key("t").document).toBe("a👨‍👩‍👧‍👦e\u0301b");
  expect(
    transposed.apply({ type: "command", action: { type: "undo" } }).state.selection.focus,
  ).toBe(3);
});

test("macOS split-line keeps the caret before the new terminator and is a single reversible edit", () => {
  const { apply, key } = fixture("abc\r\ndef");
  apply({ type: "select", anchor: 6, focus: 6 });
  const split = key("o");
  expect(split.document).toBe("abc\r\nd\r\nef");
  expect(split.state.selection.focus).toBe(6);
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("abc\r\ndef");
});

test("other platforms retain Control shortcuts rather than macOS aliases", () => {
  const { apply } = fixture("abc");
  const key = (key: string) =>
    apply({ type: "key", key, modifiers: { ...none, ctrl: true }, platform: "other" });
  expect(key("a").selections).toEqual([{ anchor: 0, focus: 3 }]);
  expect(key("f").search.open).toBe(true);
});
