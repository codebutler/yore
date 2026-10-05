import { expect, test } from "bun:test";
import { editorAdjacentLine } from "./editor-adjacent-line.ts";

test("adjacent logical rows exclude CRLF terminators and retain empty rows", () => {
  const text = "abc\r\n\r\nxyz\n";
  expect(editorAdjacentLine(text, 2, false)).toBeNull();
  expect(editorAdjacentLine(text, 2, true)).toEqual({ start: 5, end: 5, probe: 5 });
  expect(editorAdjacentLine(text, 5, false)).toEqual({ start: 0, end: 3, probe: 2 });
  expect(editorAdjacentLine(text, 8, false)).toEqual({ start: 5, end: 5, probe: 5 });
  expect(editorAdjacentLine(text, 8, true)).toEqual({ start: 11, end: 11, probe: 11 });
  expect(editorAdjacentLine(text, 11, true)).toBeNull();
});
