import { expect, test } from "bun:test";
import { SkiaEditorParagraphs } from "./skia-editor-paragraphs.ts";
import type { SkiaText } from "./skia-text.ts";

test("paragraph cache reshapes only edited blocks and draws only intersecting blocks", () => {
  const layout = new SkiaEditorParagraphs();
  const created: string[] = [],
    drawn: string[] = [],
    disposed: string[] = [];
  const create = (value: string): ReturnType<SkiaText["editingLayout"]> => {
    created.push(value);
    return {
      width: 100,
      height: value.split("\n").length * 20,
      ranges: () => [],
      caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
      hit: () => 0,
      draw: () => {
        drawn.push(value);
      },
      dispose: () => {
        disposed.push(value);
      },
    };
  };
  const source = Array.from({ length: 400 }, (_, line) => `line ${line}`).join("\n");
  layout.update(source, [], "theme", create);
  expect(created).toHaveLength(4);
  const original = [...created];
  created.length = 0;
  layout.update(source + "!", [], "theme", create);
  expect(created).toEqual([original[3] + "!"]);
  expect(disposed).toEqual([original[3]]);
  layout.draw({} as Parameters<ReturnType<SkiaText["editingLayout"]>["draw"]>[0], 0, 0, 2600, 2800);
  expect(drawn).toEqual([original[1]]);
  layout.dispose();
  expect(disposed).toHaveLength(5);
  expect(() => layout.caret(0)).toThrow("disposed");
  expect(() => layout.ranges(0, 1)).toThrow("disposed");
  expect(() => layout.update("again", [], "theme", create)).toThrow("disposed");
  layout.dispose();
  expect(disposed).toHaveLength(5);
});

test("failed paragraph replacement keeps the previous layout and releases partial allocations", () => {
  const layout = new SkiaEditorParagraphs();
  const failure = { reason: "shape failed" };
  let disposed = 0;
  const create = (): ReturnType<SkiaText["editingLayout"]> => ({
    width: 20,
    height: 20,
    ranges: () => [],
    caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
    hit: () => 0,
    draw: () => {},
    dispose: () => {
      disposed++;
    },
  });
  layout.update("original", [], "old", create);
  let calls = 0,
    caught: unknown;
  try {
    layout.update(Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n"), [], "new", () => {
      if (++calls === 2) throw failure;
      return create();
    });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(disposed).toBe(1);
  expect(layout.height).toBe(20);
  expect(layout.caret(0)).toEqual({ left: 0, top: 0, width: 1, height: 20 });
  layout.dispose();
  expect(disposed).toBe(2);
});
