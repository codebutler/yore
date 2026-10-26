import { expect, test } from "bun:test";
import {
  TextSelection,
  compareDocumentOrder,
  wordRange,
  type SelectableText,
} from "./text-selection.ts";
import type { WidgetId } from "./types.ts";

const id = (n: number) => n as WidgetId;

// A tree: 1 ─┬─ 2 ("one two")
//            ├─ 3 ─┬─ 4 ("three")
//            │     └─ 5 (not selectable)
//            └─ 6 ("four five")
const PARENT = new Map<number, number | null>([
  [1, null],
  [2, 1],
  [3, 1],
  [4, 3],
  [5, 3],
  [6, 1],
]);
const CHILDREN = new Map<number, number[]>([
  [1, [2, 3, 6]],
  [3, [4, 5]],
]);
const TEXT = new Map<number, string>([
  [2, "one two"],
  [4, "three"],
  [6, "four five"],
]);
const ORDER = [1, 2, 3, 4, 5, 6];

function fixture() {
  let changes = 0;
  const source = (n: WidgetId): SelectableText | null => {
    const text = TEXT.get(n);
    return text === undefined
      ? null
      : {
          length: text.length,
          text: (range) => text.slice(range.start, range.end),
          wordAt: (offset) => wordRange(text, offset),
        };
  };
  const compare = (a: WidgetId, b: WidgetId) =>
    compareDocumentOrder(
      a,
      b,
      (n) => (PARENT.get(n) ?? null) as WidgetId | null,
      (n) => (CHILDREN.get(n) ?? []) as WidgetId[],
    );
  const selection = new TextSelection({
    source,
    compare,
    between: (first, last) =>
      ORDER.filter(
        (n) => ORDER.indexOf(n) > ORDER.indexOf(first) && ORDER.indexOf(n) < ORDER.indexOf(last),
      )
        .filter((n) => TEXT.has(n))
        .map(id),
    changed: () => changes++,
  });
  let time = 0;
  const at = (x: number, extend = false) => ({ x, y: 0, time: (time += 1000), extend });
  return { selection, at, changes: () => changes, TEXT };
}

test("document order: ancestors first, then siblings in order", () => {
  const parent = (n: WidgetId) => (PARENT.get(n) ?? null) as WidgetId | null;
  const children = (n: WidgetId) => (CHILDREN.get(n) ?? []) as WidgetId[];
  const cmp = (a: number, b: number) =>
    Math.sign(compareDocumentOrder(id(a), id(b), parent, children));
  expect(cmp(2, 6)).toBe(-1);
  expect(cmp(4, 2)).toBe(1);
  expect(cmp(3, 4)).toBe(-1);
  expect(cmp(5, 6)).toBe(-1);
  expect(cmp(4, 4)).toBe(0);
});

test("a press places a caret, which selects nothing", () => {
  const { selection, at } = fixture();
  selection.press(id(2), 1, 3, at(0));
  expect(selection.hasSelection).toBe(false);
  expect(selection.rangeFor(id(2))).toBeNull();
  expect(selection.selectedText()).toBe("");
});

test("a drag inside one text selects its range, either way", () => {
  const { selection, at } = fixture();
  selection.press(id(2), 1, 6, at(0));
  expect(selection.drag(1, id(2), 2)).toBe(true);
  expect(selection.rangeFor(id(2))).toEqual({ start: 2, end: 6 });
  expect(selection.selectedText()).toBe("e tw");
  selection.release(1);
  expect(selection.dragging(1)).toBe(false);
  expect(selection.drag(1, id(2), 0)).toBe(false);
  expect(selection.selectedText()).toBe("e tw");
});

test("a drag across texts selects every selectable text between, one per line", () => {
  const { selection, at } = fixture();
  selection.press(id(2), 1, 4, at(0));
  selection.drag(1, id(6), 4);
  expect(selection.rangeFor(id(2))).toEqual({ start: 4, end: 7 });
  expect(selection.rangeFor(id(4))).toEqual({ start: 0, end: 5 });
  expect(selection.rangeFor(id(5))).toBeNull();
  expect(selection.rangeFor(id(6))).toEqual({ start: 0, end: 4 });
  expect(selection.selectedText()).toBe("two\nthree\nfour");
  // Backwards: the same text.
  selection.press(id(6), 2, 4, at(500));
  selection.drag(2, id(2), 4);
  expect(selection.selectedText()).toBe("two\nthree\nfour");
});

test("two clicks select a word and three the whole text; a drag grows by that unit", () => {
  const { selection } = fixture();
  selection.press(id(6), 1, 6, { x: 0, y: 0, time: 0, extend: false });
  selection.press(id(6), 1, 6, { x: 0, y: 0, time: 100, extend: false });
  expect(selection.selectedText()).toBe("five");
  // Dragging back into "four" keeps "five" and takes the whole word.
  selection.drag(1, id(6), 1);
  expect(selection.selectedText()).toBe("four five");
  selection.press(id(6), 1, 6, { x: 0, y: 0, time: 200, extend: false });
  expect(selection.selectedText()).toBe("four five");
  selection.drag(1, id(2), 2);
  expect(selection.selectedText()).toBe("one two\nthree\nfour five");
});

test("Shift extends the selection from its anchor", () => {
  const { selection, at } = fixture();
  selection.press(id(2), 1, 4, at(0));
  selection.drag(1, id(2), 7);
  selection.release(1);
  selection.press(id(4), 1, 2, at(0, true));
  expect(selection.selectedText()).toBe("two\nth");
});

test("prune drops a selection whose end is gone; clear tells the host", () => {
  const { selection, at, changes, TEXT } = fixture();
  selection.press(id(2), 1, 0, at(0));
  selection.drag(1, id(4), 2);
  const before = changes();
  TEXT.delete(4);
  try {
    selection.prune();
    expect(selection.hasSelection).toBe(false);
    expect(changes()).toBe(before + 1);
  } finally {
    TEXT.set(4, "three");
  }
});

test("wordRange: letters and digits, nothing on a space", () => {
  expect(wordRange("don't stop-me 42x", 2)).toEqual({ start: 0, end: 5 });
  expect(wordRange("don't stop-me 42x", 8)).toEqual({ start: 6, end: 13 });
  expect(wordRange("a  b", 2)).toBeNull();
  expect(wordRange("héllo wörld", 8)).toEqual({ start: 6, end: 11 });
});
