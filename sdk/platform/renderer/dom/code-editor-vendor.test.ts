import { expect, test } from "bun:test";
import { bareWordCompletionFrom } from "./code-editor-vendor.ts";

test("explicit completion on an empty prefix starts at the cursor", () => {
  expect(bareWordCompletionFrom(null, 4, true)).toBe(4);
  expect(bareWordCompletionFrom({ from: 4, to: 4 }, 4, true)).toBe(4);
});

test("an empty prefix without an explicit trigger offers nothing", () => {
  expect(bareWordCompletionFrom(null, 4, false)).toBeNull();
  expect(bareWordCompletionFrom({ from: 4, to: 4 }, 4, false)).toBeNull();
});

test("a typed prefix completes over that word", () => {
  expect(bareWordCompletionFrom({ from: 2, to: 6 }, 6, false)).toBe(2);
  expect(bareWordCompletionFrom({ from: 2, to: 6 }, 6, true)).toBe(2);
});

import { EditorState } from "../../../../vendor/codemirror/codemirror.mjs";
import { expressionAt, mapBreakpointLines } from "./code-editor-vendor.ts";

const expr = (text: string, index: number) => {
  const found = expressionAt(text, index);
  return found ? text.slice(found.start, found.end) : null;
};

test("a data tip's expression is the dotted chain up to the hovered word", () => {
  const line = "  Label1.caption = Text1.text + _count";
  expect(expr(line, line.indexOf("caption") + 2)).toBe("Label1.caption");
  expect(expr(line, line.indexOf("Label1") + 1)).toBe("Label1");
  expect(expr(line, line.indexOf("text") + 4)).toBe("Text1.text");
  expect(expr(line, line.indexOf("_count"))).toBe("_count");
  expect(expr(line, line.indexOf("="))).toBeNull();
  expect(expr("this.total", 7)).toBe("this.total");
  expect(expr("var x = 1", 1)).toBeNull();
  expect(expr("x = 12", 5)).toBeNull();
  expect(expr('System.print("Text1")', 16)).toBeNull();
  expect(expr("x // Text1", 7)).toBeNull();
});

function edit(
  doc: string,
  lines: number[],
  changes: { from: number; to?: number; insert?: string },
) {
  const startState = EditorState.create({ doc });
  const tr = startState.update({ changes });
  const next = mapBreakpointLines(new Set(lines), {
    startState,
    state: tr.state,
    changes: tr.changes,
  });
  return next ? [...next].sort((a, b) => a - b) : null;
}

test("breakpoints follow inserted and deleted lines", () => {
  const doc = "a\nb\nc\nd";
  // A line inserted above moves the mark down.
  expect(edit(doc, [3], { from: 0, insert: "new\n" })).toEqual([4]);
  // Enter at the start of the marked line moves it with its text.
  expect(edit(doc, [3], { from: 4, insert: "\n" })).toEqual([4]);
  // An edit below leaves it alone.
  expect(edit(doc, [2], { from: 6, insert: "x" })).toBeNull();
  // Deleting the line above moves it up.
  expect(edit(doc, [3], { from: 0, to: 2 })).toEqual([2]);
  // Deleting the marked line drops the mark.
  expect(edit(doc, [2, 4], { from: 2, to: 4 })).toEqual([3]);
});

import { foldRangeAt } from "./code-editor-vendor.ts";

test("a fold runs from the end of its first line to its last line", () => {
  const doc = EditorState.create({
    doc: "class A {\n  foo() {\n    x\n  }\n  bar() { 1 }\n  baz() {\n    y\n    z }\n}",
  }).doc;
  // Member ending in a lone `}`: the bracket stays visible (`foo() {…}`).
  const foo = foldRangeAt(doc, [{ from: 2, to: 4 }], 2)!;
  expect(doc.sliceString(foo.from, foo.to)).toBe("\n    x\n  ");
  // A last line with code before its bracket folds whole.
  const baz = foldRangeAt(doc, [{ from: 6, to: 8 }], 6)!;
  expect(doc.sliceString(baz.from, baz.to)).toBe("\n    y\n    z }");
  // One-line regions fold nothing; lines that start no region fold nothing.
  expect(foldRangeAt(doc, [{ from: 5, to: 5 }], 5)).toBeNull();
  expect(foldRangeAt(doc, [{ from: 2, to: 4 }], 3)).toBeNull();
  // The longest region starting on a line wins; past-the-end clamps.
  const all = foldRangeAt(
    doc,
    [
      { from: 1, to: 4 },
      { from: 1, to: 99 },
    ],
    1,
  )!;
  expect(doc.sliceString(all.to, all.to + 1)).toBe("}");
  expect(all.to).toBe(doc.length - 1);
});
