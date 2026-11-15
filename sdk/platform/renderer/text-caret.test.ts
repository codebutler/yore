import { expect, test } from "bun:test";
import { parseTextCaretStyle, textCaretCharacter, textCaretRect } from "./text-caret.ts";

test("unset and invalid caret preferences default to block", () => {
  for (const value of [null, undefined, "", "invalid", "block"])
    expect(parseTextCaretStyle(value)).toBe("block");
  expect(parseTextCaretStyle("bar")).toBe("bar");
  expect(parseTextCaretStyle("underline")).toBe("underline");
});

test("caret shapes preserve the insertion anchor and fit the character cell", () => {
  const anchor = { left: 15, top: 8, height: 20 };
  expect(textCaretRect(anchor, "block", 9)).toEqual({
    left: 15,
    top: 8,
    right: 24,
    bottom: 28,
    width: 9,
    height: 20,
  });
  expect(textCaretRect(anchor, "bar", 9)).toMatchObject({ width: 1, height: 20, top: 8 });
  expect(textCaretRect(anchor, "underline", 9)).toMatchObject({ width: 9, height: 2, top: 26 });
  expect(anchor).toEqual({ left: 15, top: 8, height: 20 });
});

test("a block covers a whole grapheme and leaves a cell at line endings", () => {
  const text = "a\u0301👩‍💻\n";
  expect(textCaretCharacter(text, 0)).toBe("a\u0301");
  expect(textCaretCharacter(text, 2)).toBe("👩‍💻");
  expect(textCaretCharacter(text, text.length - 1)).toBe(" ");
  expect(textCaretCharacter(text, text.length)).toBe(" ");
  expect(textCaretCharacter("\t", 0)).toBe(" ");
});

test("painted carets exclude line leading in compact inputs", () => {
  const anchor = { left: 8, top: 1.8, height: 22.4 };
  for (const style of ["block", "bar", "underline"] as const) {
    const rect = textCaretRect(anchor, style, 7, 16);
    expect(rect.top).toBeGreaterThan(3);
    expect(rect.bottom).toBeLessThan(23);
    expect(rect.height).toBe(style === "underline" ? 2 : 16);
  }
  // A short visual line still limits the painted cell.
  expect(textCaretRect({ left: 0, top: 0, height: 10 }, "block", 7, 16).height).toBe(10);
});
