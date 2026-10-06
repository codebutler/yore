import { expect, test } from "bun:test";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

const modifiers = { shift: false, ctrl: false, meta: false, alt: true };
const fixture = (text: string) => {
  const session = new TextEditingSession(text);
  return (input: EditingInput, readOnly = false) =>
    session.apply({ input }, readOnly, { code: true });
};

test("line movement keeps mixed terminators, directional ranges and primary selection through undo", () => {
  const apply = fixture("a\r\nbb\nccc\r\ndddd");
  const ranges = [
    { anchor: 5, focus: 3 },
    { anchor: 12, focus: 12 },
  ];
  apply({ type: "select-ranges", ranges, primary: 1 });
  const result = apply({ type: "key", key: "ArrowUp", modifiers });
  expect(result.document).toBe("bb\r\na\ndddd\r\nccc");
  expect(result.selections).toEqual([
    { anchor: 2, focus: 0 },
    { anchor: 7, focus: 7 },
  ]);
  expect(result.primarySelection).toBe(1);
  const undo = apply({ type: "command", action: { type: "undo" } });
  expect(undo.document).toBe("a\r\nbb\nccc\r\ndddd");
  expect(undo.selections).toEqual(ranges);
  expect(undo.primarySelection).toBe(1);
});

test("adjacent selected rows move as a block and retain boundary carets", () => {
  const apply = fixture("a\nb\nc\nd\ne");
  apply({
    type: "select-ranges",
    ranges: [
      { anchor: 0, focus: 0 },
      { anchor: 4, focus: 4 },
      { anchor: 6, focus: 6 },
    ],
    primary: 2,
  });
  const up = apply({ type: "key", key: "ArrowUp", modifiers });
  expect(up.document).toBe("a\nc\nd\nb\ne");
  expect(up.selections).toEqual([
    { anchor: 0, focus: 0 },
    { anchor: 2, focus: 2 },
    { anchor: 4, focus: 4 },
  ]);
  const unchanged = apply({ type: "key", key: "ArrowDown", modifiers }, true);
  expect(unchanged.document).toBe(up.document);
});

test("copying lines chooses the requested copy, preserves CRLF and undoes atomically", () => {
  for (const down of [false, true]) {
    const apply = fixture("aa\r\nbb\r\ncc");
    apply({
      type: "select-ranges",
      ranges: [
        { anchor: 1, focus: 1 },
        { anchor: 9, focus: 9 },
      ],
      primary: 1,
    });
    const copied = apply({
      type: "key",
      key: down ? "ArrowDown" : "ArrowUp",
      modifiers: { ...modifiers, shift: true },
    });
    expect(copied.document).toBe("aa\r\naa\r\nbb\r\ncc\r\ncc");
    expect(copied.selections).toEqual(
      down
        ? [
            { anchor: 5, focus: 5 },
            { anchor: 17, focus: 17 },
          ]
        : [
            { anchor: 1, focus: 1 },
            { anchor: 13, focus: 13 },
          ],
    );
    const undo = apply({ type: "command", action: { type: "undo" } });
    expect(undo.document).toBe("aa\r\nbb\r\ncc");
    expect(undo.selections).toEqual([
      { anchor: 1, focus: 1 },
      { anchor: 9, focus: 9 },
    ]);
  }
});

test("copy-up maps a selection ending at the following line start like the prior editor", () => {
  const apply = fixture("a\nb");
  apply({ type: "select", anchor: 0, focus: 2 });
  const copied = apply({ type: "key", key: "ArrowUp", modifiers: { ...modifiers, shift: true } });
  expect(copied.document).toBe("a\na\nb");
  expect(copied.selections).toEqual([{ anchor: 0, focus: 4 }]);
  expect(apply({ type: "command", action: { type: "undo" } }).selections).toEqual([
    { anchor: 0, focus: 2 },
  ]);
});

test("delete-line keeps the next row's desired column and restores CRLF selections on undo", () => {
  const apply = fixture("aa\r\nbbbb\r\ncc\r\ndddd");
  const ranges = [
    { anchor: 1, focus: 1 },
    { anchor: 11, focus: 11 },
  ];
  apply({ type: "select-ranges", ranges, primary: 1 });
  const deleted = apply({
    type: "key",
    key: "K",
    modifiers: { ...modifiers, alt: false, meta: true, shift: true },
  });
  expect(deleted.document).toBe("bbbb\r\ndddd");
  expect(deleted.selections).toEqual([
    { anchor: 1, focus: 1 },
    { anchor: 7, focus: 7 },
  ]);
  expect(deleted.primarySelection).toBe(1);
  const undo = apply({ type: "command", action: { type: "undo" } });
  expect(undo.document).toBe("aa\r\nbbbb\r\ncc\r\ndddd");
  expect(undo.selections).toEqual(ranges);
});

test("delete-line handles last, empty and fully selected documents without stranding terminators", () => {
  for (const [source, anchor, focus, expected, caret] of [
    ["aa\r\nbb", 6, 6, "aa", 2],
    ["aa\r\n", 4, 4, "aa", 2],
    ["aa\r\nbb", 0, 6, "", 0],
    ["", 0, 0, "", 0],
  ] as const) {
    const apply = fixture(source);
    apply({ type: "select", anchor, focus });
    const input = {
      type: "key",
      key: "k",
      modifiers: { ...modifiers, alt: false, ctrl: true, shift: true },
    } as const;
    expect(apply(input, true).document).toBe(source);
    const deleted = apply(input);
    expect(deleted.document).toBe(expected);
    expect(deleted.selections).toEqual([{ anchor: caret, focus: caret }]);
  }
});

test("delete-line uses the host's adjacent logical row hit rather than the next soft wrap", () => {
  const apply = fixture("abcdef\nuvwxyz");
  apply({ type: "select", anchor: 2, focus: 2 });
  const deleted = apply({
    type: "key",
    key: "K",
    modifiers: { ...modifiers, alt: false, meta: true, shift: true },
    visual: [{ x: 10, up: 0, down: 5, start: 0, end: 3, cursorBelow: 8, pageUp: 0, pageDown: 13 }],
  });
  expect(deleted.document).toBe("uvwxyz");
  expect(deleted.state.selection).toEqual({ anchor: 1, focus: 1 });
});
