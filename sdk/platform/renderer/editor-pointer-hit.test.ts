import { expect, test } from "bun:test";
import { editorPointerHit } from "./editor-pointer-hit.ts";

test("pointer search keeps the measured RTL edge rather than logical line end", () => {
  const run = { from: 4, to: 6, level: 1 };
  const caret = (offset: number) => ({ left: 32 + (6 - offset) * 8, top: 0, bottom: 20 });
  expect(editorPointerHit([run], 500, 10, caret, (at) => [at])).toEqual({
    offset: 4,
    bidi: { level: 1, association: 1 },
  });
  expect(editorPointerHit([run], 0, 10, caret, (at) => [at])).toEqual({
    offset: 6,
    bidi: { level: 1, association: -1 },
  });
});

test("directional pointer search is bounded and stays on the pointed visual row", () => {
  let reads = 0;
  const hit = editorPointerHit(
    [{ from: 0, to: 1_000_000, level: 0 }],
    35,
    110,
    (at) => {
      reads++;
      return {
        left: (at % 100) * 10,
        top: Math.floor(at / 100) * 20,
        bottom: Math.floor(at / 100) * 20 + 20,
      };
    },
    (at) => [at],
  );
  expect(hit.offset).toBe(503);
  expect(reads).toBeLessThan(30);
});

test("pointer candidates snap to a whole grapheme before selection", () => {
  const hit = editorPointerHit(
    [{ from: 0, to: 12, level: 0 }],
    4,
    10,
    (at) => ({ left: at, top: 0, bottom: 20 }),
    () => [2, 8],
  );
  expect(hit.offset).toBe(2);
});

test("clicking beyond a wrapped row retains its backward boundary caret", () => {
  const caret = (offset: number, association: -1 | 1) => {
    const previous = offset > 0 && offset % 10 === 0 && association < 0;
    const row = Math.floor(offset / 10) - Number(previous);
    return { left: previous ? 100 : (offset % 10) * 10, top: row * 20, bottom: row * 20 + 20 };
  };
  expect(editorPointerHit([{ from: 0, to: 30, level: 0 }], 150, 10, caret, (at) => [at])).toEqual({
    offset: 10,
    bidi: { level: 0, association: -1 },
  });
  expect(editorPointerHit([{ from: 0, to: 30, level: 0 }], 0, 30, caret, (at) => [at])).toEqual({
    offset: 10,
    bidi: { level: 0, association: 1 },
  });
});
