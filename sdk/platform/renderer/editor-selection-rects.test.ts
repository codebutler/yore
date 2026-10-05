import { expect, test } from "bun:test";
import { editorSelectionRects } from "./editor-selection-rects.ts";

test("newline selection fills blank rows, preserves direction and unions styled runs", () => {
  const glyphs = [
    { left: 0, top: 2, width: 8, height: 16 },
    { left: 8, top: 2, width: 12, height: 16 },
    { left: 8, top: 2, width: 12, height: 16 },
  ];
  const offsets: number[] = [];
  const caret = (offset: number) => {
    offsets.push(offset);
    return { left: offset === 3 ? 20 : 0, top: offset === 3 ? 2 : 22, width: 1, height: 16 };
  };
  const result = editorSelectionRects("ab\r\n\nlast", 5, 0, glyphs, caret, 100, () => false, 20);
  expect(offsets).toEqual([3, 4]);
  expect(result).toEqual([
    { left: 0, top: 0, width: 100, height: 20 },
    { left: 0, top: 20, width: 100, height: 20 },
  ]);
});

test("unselected separators and folded rows do not acquire selection paint", () => {
  const caret = () => {
    throw new Error("Unselected or hidden newline must not be measured");
  };
  const glyphs = [{ left: 10, top: 0, width: 20, height: 20 }];
  expect(editorSelectionRects("abc\n", 1, 3, glyphs, caret, 100, () => false)).toEqual(glyphs);
  expect(editorSelectionRects("abc\n", 1, 4, glyphs, caret, 100, () => true)).toEqual(glyphs);
  expect(editorSelectionRects("abc\n", 3, 3, glyphs, caret, 100, () => false)).toEqual([]);
});

test("disjoint visual fragments stay separate and horizontally scrolled rows reach the supplied edge", () => {
  const glyphs = [
    { left: 0, top: 0, width: 10, height: 20 },
    { left: 30, top: 0, width: 20, height: 20 },
  ];
  expect(
    editorSelectionRects(
      "abc\n",
      0,
      4,
      glyphs,
      () => ({ left: 50, top: 0, width: 1, height: 20 }),
      180,
      () => false,
    ),
  ).toEqual([glyphs[0], { left: 30, top: 0, width: 150, height: 20 }]);
});
