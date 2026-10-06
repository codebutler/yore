import { expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { SearchCursor } from "@codemirror/search";
import { editorOccurrences } from "./editor-occurrences.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

const modifiers = { shift: false, ctrl: false, alt: false, meta: true };

test("literal occurrence offsets match the prior cursor across Unicode normalization and repeated prefixes", () => {
  for (const [text, query] of [
    ["aaaabaaaab", "aaab"],
    ["aaaaa", "aa"],
    ["é e\u0301 é", "é"],
    ["ﬀ ff f", "f"],
    ["Ａ A a", "A"],
    ["👨‍👩‍👧‍👦 x 👨‍👩‍👧‍👦", "👨‍👩‍👧‍👦"],
    ["first\r\nsecond\nfirst\r\n", "first\r\n"],
  ]) {
    const cursor = new SearchCursor(
      EditorState.create({ doc: text, extensions: [EditorState.lineSeparator.of("\n")] }).doc,
      query,
    );
    const matches: { from: number; to: number }[] = [];
    while (!cursor.next().done) matches.push({ from: cursor.value.from, to: cursor.value.to });
    expect([...editorOccurrences(text, query)]).toEqual(matches);
  }
});

test("select-next occurrence expands words, wraps, skips embedded words and preserves the primary range", () => {
  const session = new TextEditingSession("foo food foo FOO foo");
  const apply = (input: EditingInput, readOnly = false) =>
    session.apply({ input }, readOnly, { code: true });
  apply({ type: "select", anchor: 10, focus: 10 });
  const next = () => apply({ type: "key", key: "d", modifiers }, true);
  expect(next().selections).toEqual([{ anchor: 9, focus: 12 }]);
  expect(next().selections).toEqual([
    { anchor: 9, focus: 12 },
    { anchor: 17, focus: 20 },
  ]);
  const wrapped = next();
  expect(wrapped.selections).toEqual([
    { anchor: 0, focus: 3 },
    { anchor: 9, focus: 12 },
    { anchor: 17, focus: 20 },
  ]);
  expect(wrapped.primarySelection).toBe(1);
  expect(wrapped.revealOffset).toBe(3);
  expect(apply({ type: "command", action: { type: "read-selection" } }).revealOffset).toBe(3);
  expect(next().handled).toBe(true);
  expect(apply({ type: "text", text: "bar" }).document).toBe("bar food bar FOO bar");
  expect(apply({ type: "command", action: { type: "undo" } }).selections).toEqual(
    wrapped.selections,
  );
  session.dispose();
});

test("select-all occurrences uses literal substring matches and leaves documents untouched", () => {
  const session = new TextEditingSession("foo food foo");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  apply({ type: "select", anchor: 9, focus: 12 });
  const result = apply({ type: "key", key: "L", modifiers: { ...modifiers, shift: true } });
  expect(result.selections).toEqual([
    { anchor: 0, focus: 3 },
    { anchor: 4, focus: 7 },
    { anchor: 9, focus: 12 },
  ]);
  expect(result.primarySelection).toBe(2);
  expect(result.document).toBe("foo food foo");
  session.dispose();
});

test("indent shortcut deduplicates rows and restores all selections with one undo", () => {
  const session = new TextEditingSession("aa\r\nbb");
  const apply = (input: EditingInput, readOnly = false) =>
    session.apply({ input }, readOnly, { code: true });
  const ranges = [
    { anchor: 0, focus: 0 },
    { anchor: 1, focus: 1 },
    { anchor: 5, focus: 5 },
  ];
  apply({ type: "select-ranges", ranges, primary: 2 });
  expect(apply({ type: "key", key: "]", modifiers }, true).document).toBe("aa\r\nbb");
  expect(apply({ type: "key", key: "]", modifiers }).document).toBe("  aa\r\n  bb");
  const undo = apply({ type: "command", action: { type: "undo" } });
  expect(undo.selections).toEqual(ranges);
  session.dispose();
});
