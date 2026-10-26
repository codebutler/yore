import { expect, test } from "bun:test";
import { EditorViewportLines } from "./editor-viewport-lines.ts";

test("unwrapped viewport offsets stay on complete CRLF lines with bounded overscan", () => {
  const text = Array.from({ length: 2000 }, (_, i) => `line ${i}\r\n`).join("");
  const viewport = new EditorViewportLines();
  const range = viewport.range(text, 1000 * 20 + 12, 400, 20)!;
  expect(range.first).toBe(980);
  expect(range.last).toBe(1040);
  expect(text.slice(range.from, range.to).split("\r\n")[0]).toBe("line 980");
  expect(text.slice(range.from, range.to).endsWith("line 1039\r\n")).toBe(true);
  expect(viewport.range(text, 0, 400, 20)!.from).toBe(0);
  expect(viewport.range(text, 1e9, 400, 20)!.to).toBe(text.length);
});

test("replacement refreshes line offsets, including lone CR visual breaks", () => {
  const viewport = new EditorViewportLines();
  viewport.range("line\n".repeat(2000), 10000, 400, 20);
  expect(viewport.range("small\r\n", 10000, 400, 20)).toEqual({
    first: 1,
    last: 2,
    from: 7,
    to: 7,
    total: 2,
    logicalFirst: 2,
  });
  expect(viewport.range("bare\rreturn", 0, 400, 20)).toEqual({
    first: 0,
    last: 2,
    from: 0,
    to: 11,
    total: 2,
    logicalFirst: 1,
  });
  expect(viewport.lineAt(5)).toBe(1);
  expect(viewport.lineCount("bare\rreturn")).toBe(1);
  expect(viewport.lineCount("a\r\nb\nc")).toBe(3);
  expect(viewport.range("text", 0, 400, NaN)).toBeNull();
  expect(viewport.range("", 0, 400, 20)).toEqual({
    first: 0,
    last: 1,
    from: 0,
    to: 0,
    total: 1,
    logicalFirst: 1,
  });
});
