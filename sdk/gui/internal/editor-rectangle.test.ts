import { expect, test } from "bun:test";
import { editorColumn, editorRectangle } from "./editor-rectangle.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

test("rectangular ranges preserve tabs, short rows, grapheme boundaries and horizontal direction", () => {
  const source = "abcd\nx\n\tz👨‍👩‍👦end";
  expect(editorColumn(source, 9)).toBe(5);
  expect(editorRectangle(source, 2, 9)).toEqual([
    { anchor: 2, focus: 4 },
    { anchor: 6, focus: 6 },
    { anchor: 8, focus: 9 },
  ]);
  expect(editorRectangle(source, 9, 2)).toEqual([
    { anchor: 4, focus: 2 },
    { anchor: 6, focus: 6 },
    { anchor: 9, focus: 8 },
  ]);
  expect(editorRectangle("abc\r\nx\r\n", 1, 8)).toEqual([
    { anchor: 1, focus: 0 },
    { anchor: 6, focus: 5 },
    { anchor: 8, focus: 8 },
  ]);
});

test("rectangle drag edits every row atomically and undo restores the rectangle", () => {
  const source = "abcd\nx\n\tz👨‍👩‍👦end";
  const session = new TextEditingSession(source);
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  apply({
    type: "pointer",
    phase: "down",
    offset: 2,
    rectangular: true,
    extend: false,
    add: false,
  });
  const selected = apply({ type: "pointer", phase: "move", offset: 9, extend: false, add: false });
  expect(selected.selections).toEqual(editorRectangle(source, 2, 9));
  expect(selected.primarySelection).toBe(2);
  apply({ type: "pointer", phase: "up", offset: 9, extend: false, add: false });
  expect(apply({ type: "text", text: "X" }).document).toBe("abX\nxX\n\tX👨‍👩‍👦end");
  const undo = apply({ type: "command", action: { type: "undo" } });
  expect(undo.document).toBe(source);
  expect(undo.selections).toEqual(selected.selections);
  expect(
    apply({ type: "pointer", phase: "move", offset: 0, extend: false, add: false }).handled,
  ).toBe(false);
  session.dispose();
});

test("a remote insertion before an active rectangle maps its anchor without selecting the new row", () => {
  const session = new TextEditingSession("abcd\nwxyz");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  apply({
    type: "pointer",
    phase: "down",
    offset: 2,
    rectangular: true,
    extend: false,
    add: false,
  });
  apply({ type: "remote", edits: [{ from: 0, to: 0, text: "new\n" }] });
  expect(
    apply({ type: "pointer", phase: "move", offset: 13, extend: false, add: false }).selections,
  ).toEqual([
    { anchor: 6, focus: 8 },
    { anchor: 11, focus: 13 },
  ]);
  session.dispose();
});
