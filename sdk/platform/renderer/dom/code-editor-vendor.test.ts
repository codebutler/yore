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

// ── Wren syntax colouring of type annotations ──────────────────────────────

import { wrenStreamParser } from "./code-editor-vendor.ts";
import type { StringStream } from "@codemirror/language";

/** The keywords the Wren tokenizer colours in `source`, line by line, driven
 *  through the parts of CodeMirror's StringStream it uses. */
function wrenKeywords(source: string): string[][] {
  const state = wrenStreamParser.startState!(2);
  return source.split("\n").map((line) => {
    const stream = {
      string: line,
      pos: 0,
      start: 0,
      sol() {
        return this.pos === 0;
      },
      next() {
        return this.string[this.pos++];
      },
      match(re: RegExp) {
        const m = re.exec(this.string.slice(this.pos));
        if (!m || m.index !== 0) return null;
        this.pos += m[0].length;
        return m;
      },
      current() {
        return this.string.slice(this.start, this.pos);
      },
    };
    const out: string[] = [];
    while (stream.pos < line.length) {
      stream.start = stream.pos;
      const style = wrenStreamParser.token(stream as unknown as StringStream, state);
      if (style === "keyword") out.push(stream.current());
    }
    return out;
  });
}

test("the annotation words are keywords in a type and names elsewhere", () => {
  expect(wrenKeywords("  find(name as String) as Contact or Null {")).toEqual([["as", "as", "or"]]);
  expect(wrenKeywords("class Stack(of T) is Store(of T) {")).toEqual([["class", "of", "is", "of"]]);
  expect(wrenKeywords("  map(of U)(fn as Fn(T) as U) as List(of U) { _items }")).toEqual([
    ["of", "as", "as", "as", "of"],
  ]);
  expect(wrenKeywords("list.each {|v as Num or String, i| v or i }")).toEqual([["as", "or"]]);
  expect(wrenKeywords("for (c as Contact or Null in all) or")).toEqual([["for", "as", "or", "in"]]);
  expect(wrenKeywords("record Contact { name as String, phone as String or Null }")).toEqual([
    ["record", "as", "as", "or"],
  ]);
});

test("`of`, `or` and `record` used as names stay names", () => {
  expect(wrenKeywords("var or = 1\nvar record = or\nrecord.add(of)")).toEqual([
    ["var"],
    ["var"],
    [],
  ]);
  expect(wrenKeywords("  add(of, or) { of + or }")).toEqual([[]]);
  // A type ends with its line.
  expect(wrenKeywords("var total as Num\nor")).toEqual([["var", "as"], []]);
  expect(wrenKeywords("var n as Num = a\nb")).toEqual([["var", "as"], []]);
});
