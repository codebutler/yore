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

test("insert-line-below preserves selected text, indentation, CRLF and directional undo", () => {
  for (const platform of ["mac", "other"] as const) {
    const { apply } = fixture("  first\r\n  second");
    apply({ type: "select", anchor: 14, focus: 3 });
    const input: EditingInput = {
      type: "key",
      key: "Enter",
      modifiers: { ...none, meta: platform === "mac", ctrl: platform === "other" },
      platform,
    };
    expect(apply(input, true).document).toBe("  first\r\n  second");
    const inserted = apply(input);
    expect(inserted.document).toBe("  first\r\n  second\r\n  ");
    expect(inserted.state.selection).toEqual({ anchor: 21, focus: 21 });
    const undo = apply({ type: "command", action: { type: "undo" } });
    expect(undo.document).toBe("  first\r\n  second");
    expect(undo.state.selection).toEqual({ anchor: 14, focus: 3 });
  }
});

test("insert-line-below applies to multiple cursors in one history event", () => {
  const { apply, key } = fixture("one\r\n  two\r\nthree");
  const ranges = [
    { anchor: 1, focus: 1 },
    { anchor: 8, focus: 8 },
  ];
  apply({ type: "select-ranges", ranges, primary: 1 });
  const inserted = key("Enter", { ...none, meta: true });
  expect(inserted.document).toBe("one\r\n\r\n  two\r\n  \r\nthree");
  expect(inserted.selections).toEqual([
    { anchor: 5, focus: 5 },
    { anchor: 16, focus: 16 },
  ]);
  expect(inserted.primarySelection).toBe(1);
  const undo = apply({ type: "command", action: { type: "undo" } });
  expect(undo.document).toBe("one\r\n  two\r\nthree");
  expect(undo.selections).toEqual(ranges);
});

test("select-line includes the terminator, merges adjacent ranges and works read-only", () => {
  for (const platform of ["mac", "other"] as const) {
    const { apply } = fixture("one\r\ntwo\r\nthree\r\nfour");
    apply({
      type: "select-ranges",
      ranges: [
        { anchor: 1, focus: 1 },
        { anchor: 7, focus: 7 },
        { anchor: 19, focus: 19 },
      ],
      primary: 2,
    });
    const input: EditingInput = {
      type: "key",
      key: "l",
      platform,
      modifiers: { ...none, ctrl: platform === "mac", alt: platform === "other" },
    };
    const selected = apply(input, true);
    expect(selected.selections).toEqual([
      { anchor: 0, focus: 10 },
      { anchor: 17, focus: 21 },
    ]);
    expect(selected.primarySelection).toBe(1);
    expect(apply(input, true).selections).toEqual(selected.selections);
    expect(selected.document).toBe("one\r\ntwo\r\nthree\r\nfour");
  }
});

test("matching-bracket navigation crosses nested pairs from either edge without editing", () => {
  for (const platform of ["mac", "other"] as const) {
    const session = new TextEditingSession("{[1, 2]}\r\n(3)");
    const apply = (input: EditingInput) =>
      session.apply({ input }, true, { code: true, language: "json" });
    const jump = () =>
      apply({
        type: "key",
        key: platform === "mac" ? "\\" : "|",
        platform,
        modifiers: { ...none, shift: true, meta: platform === "mac", ctrl: platform === "other" },
      });
    for (const [from, to] of [
      [0, 8],
      [1, 7],
      [7, 1],
      [8, 0],
      [10, 13],
      [13, 10],
    ]) {
      apply({ type: "select", anchor: from, focus: from });
      expect(jump().selections).toEqual([{ anchor: to, focus: to }]);
    }
    apply({
      type: "select-ranges",
      ranges: [
        { anchor: 0, focus: 0 },
        { anchor: 13, focus: 13 },
      ],
      primary: 1,
    });
    const result = jump();
    expect(result.selections).toEqual([
      { anchor: 8, focus: 8 },
      { anchor: 10, focus: 10 },
    ]);
    expect(result.primarySelection).toBe(1);
    expect(result.document).toBe("{[1, 2]}\r\n(3)");
    expect(apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
      type: "boolean",
      value: false,
    });
    session.dispose();
  }
});

test("bracket navigation prioritizes the preceding closer and ignores literals and mismatches", () => {
  for (const [document, from, to] of [
    ["[]()", 2, 0],
    ["[]()", 1, 1],
    ['"(ignored)"', 1, 1],
    ["// (ignored)", 3, 3],
    ["([)]", 0, 0],
    ["plain", 2, 2],
  ] as const) {
    const session = new TextEditingSession(document);
    const apply = (input: EditingInput) =>
      session.apply({ input }, false, { code: true, language: "wren" });
    apply({ type: "select", anchor: from, focus: from });
    const result = apply({
      type: "key",
      key: "\\",
      modifiers: { ...none, meta: true, shift: true },
      platform: "mac",
    });
    expect(result.selections).toEqual([{ anchor: to, focus: to }]);
    expect(result.document).toBe(document);
    session.dispose();
  }
});

test("Tab focus mode persists across blur and replacement and can be toggled read-only", () => {
  for (const platform of ["mac", "other"] as const) {
    const session = new TextEditingSession("one");
    const apply = (input: EditingInput) => session.apply({ input }, true, { code: true });
    const toggle: EditingInput = {
      type: "key",
      key: "m",
      platform,
      modifiers: {
        ...none,
        ctrl: platform === "other",
        alt: platform === "mac",
        shift: platform === "mac",
      },
    };
    expect(session.tabFocusMode).toBe(false);
    expect(apply(toggle).handled).toBe(true);
    expect(session.tabFocusMode).toBe(true);
    expect(apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
      type: "boolean",
      value: false,
    });
    expect(apply({ type: "key", key: "Tab", modifiers: none, platform }).handled).toBe(false);
    apply({ type: "focus", focused: false });
    session.synchronize("replacement");
    apply({ type: "focus", focused: true });
    expect(session.tabFocusMode).toBe(true);
    expect(apply(toggle).document).toBe("replacement");
    expect(session.tabFocusMode).toBe(false);
    session.dispose();
  }
});

test("indent moves boundary carets after prefixes and preserves directional selections through undo", () => {
  const session = new TextEditingSession("one\r\ntwo\r\nthree");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  const ranges = [
    { anchor: 0, focus: 0 },
    { anchor: 8, focus: 5 },
    { anchor: 10, focus: 10 },
  ];
  apply({ type: "select-ranges", ranges, primary: 1 });
  const indented = apply({ type: "key", key: "Tab", modifiers: none });
  expect(indented.document).toBe("  one\r\n  two\r\n  three");
  expect(indented.selections).toEqual([
    { anchor: 2, focus: 2 },
    { anchor: 12, focus: 9 },
    { anchor: 16, focus: 16 },
  ]);
  expect(indented.primarySelection).toBe(1);
  const undo = apply({ type: "command", action: { type: "undo" } });
  expect(undo.selections).toEqual(ranges);
  expect(undo.document).toBe("one\r\ntwo\r\nthree");
  expect(apply({ type: "command", action: { type: "redo" } }).selections).toEqual(
    indented.selections,
  );
  expect(
    apply({ type: "key", key: "Tab", modifiers: { ...none, shift: true } }).selections,
  ).toEqual(ranges);
  session.dispose();
});

test("parent-syntax shortcut expands multiple selections read-only without edit history", () => {
  const session = new TextEditingSession('[1, {"a":2}]');
  const apply = (input: EditingInput) =>
    session.apply({ input }, true, { code: true, language: "json" });
  apply({
    type: "select-ranges",
    ranges: [
      { anchor: 1, focus: 1 },
      { anchor: 9, focus: 9 },
    ],
    primary: 1,
  });
  const input: EditingInput = {
    type: "key",
    key: "i",
    modifiers: { ...none, meta: true },
    platform: "mac",
  };
  expect(apply(input).selections).toEqual([
    { anchor: 2, focus: 1 },
    { anchor: 10, focus: 9 },
  ]);
  const expanded = apply(input);
  expect(expanded.document).toBe('[1, {"a":2}]');
  expect(expanded.selections).toEqual([{ anchor: 12, focus: 0 }]);
  expect(apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
    type: "boolean",
    value: false,
  });
  session.dispose();
});

test("syntax arrows move every caret and extend directional selections without editing", () => {
  for (const platform of ["mac", "other"] as const) {
    const document = '{"a":[1,2],"b":true}';
    const session = new TextEditingSession(document);
    const apply = (input: EditingInput) =>
      session.apply({ input }, true, { code: true, language: "json" });
    apply({
      type: "select-ranges",
      ranges: [
        { anchor: 6, focus: 6 },
        { anchor: 15, focus: 15 },
      ],
      primary: 1,
    });
    const modifiers = { ...none, ctrl: platform === "mac", alt: platform === "other" };
    const moved = apply({ type: "key", key: "ArrowRight", modifiers, platform });
    expect(moved.selections).toEqual([
      { anchor: 7, focus: 7 },
      { anchor: 19, focus: 19 },
    ]);
    const extended = apply({
      type: "key",
      key: "ArrowLeft",
      modifiers: { ...modifiers, shift: true },
      platform,
    });
    expect(extended.selections).toEqual([
      { anchor: 7, focus: 6 },
      { anchor: 19, focus: 15 },
    ]);
    expect(extended.document).toBe(document);
    expect(apply({ type: "command", action: { type: "undo" } }).document).toBe(document);
    session.dispose();
  }
});
