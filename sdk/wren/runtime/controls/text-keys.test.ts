import { expect, test } from "bun:test";
import { applyTextKey, textKeyDefault } from "./text-keys.ts";

const key = (k: string, over: Partial<{ ctrl: boolean; meta: boolean; alt: boolean }> = {}) => ({
  key: k,
  ctrl: false,
  meta: false,
  alt: false,
  ...over,
});

test("what a TextBox can re-apply after a KeyDown handler, and what it leaves native", () => {
  expect(textKeyDefault(key("a"), false)).toBe("replay");
  expect(textKeyDefault(key(" "), false)).toBe("replay");
  expect(textKeyDefault(key("é"), false)).toBe("replay");
  expect(textKeyDefault(key("Backspace"), false)).toBe("replay");
  expect(textKeyDefault(key("Delete"), false)).toBe("replay");
  // Enter is a new line in a multi-line box, the Default button's otherwise.
  expect(textKeyDefault(key("Enter"), true)).toBe("replay");
  expect(textKeyDefault(key("Enter"), false)).toBe("none");
  // The clipboard, undo and select-all chords are the browser's.
  for (const k of ["c", "v", "x", "z", "y", "a", "V"])
    expect(textKeyDefault(key(k, { ctrl: true }), false)).toBe("native");
  expect(textKeyDefault(key("c", { meta: true }), false)).toBe("native");
  // Other chords (Ctrl+S) and Alt combinations: nothing in the box.
  expect(textKeyDefault(key("s", { ctrl: true }), false)).toBe("none");
  expect(textKeyDefault(key("s", { alt: true }), false)).toBe("none");
  expect(textKeyDefault(key("Escape"), false)).toBe("none");
});

test("typing replaces the selection; Backspace and Delete remove around the caret", () => {
  expect(applyTextKey("x", "abc", { from: 1, to: 2 })).toEqual({ value: "axc", caret: 2 });
  expect(applyTextKey("x", "abc", null)).toEqual({ value: "abcx", caret: 4 });
  expect(applyTextKey("Enter", "ab", { from: 1, to: 1 })).toEqual({ value: "a\nb", caret: 2 });
  expect(applyTextKey("Backspace", "abc", { from: 2, to: 2 })).toEqual({ value: "ac", caret: 1 });
  expect(applyTextKey("Backspace", "abc", { from: 0, to: 3 })).toEqual({ value: "", caret: 0 });
  expect(applyTextKey("Backspace", "abc", { from: 0, to: 0 })).toBeNull();
  expect(applyTextKey("Delete", "abc", { from: 0, to: 0 })).toEqual({ value: "bc", caret: 0 });
  expect(applyTextKey("Delete", "abc", { from: 3, to: 3 })).toBeNull();
  // A character outside the BMP is one key, two code units.
  expect(applyTextKey("Backspace", "a😀", { from: 3, to: 3 })).toEqual({ value: "a", caret: 1 });
  expect(applyTextKey("Delete", "😀b", { from: 0, to: 0 })).toEqual({ value: "b", caret: 0 });
  expect(applyTextKey("ArrowLeft", "abc", null)).toBeNull();
});
