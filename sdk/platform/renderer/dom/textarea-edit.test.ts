import { expect, test } from "bun:test";
import { textareaEdit, textareaProjection } from "./textarea-edit.ts";
import { TextEditingSession } from "../../../gui/internal/text-editing.ts";

test("textarea projection maps normalized newlines back to exact document offsets", () => {
  expect(textareaProjection("a\r\nb\rc\n")).toEqual({
    text: "a\nb\nc\n",
    offsets: [0, 1, 3, 4, 5, 6, 7],
  });
  expect(textareaEdit("a\r\nb\rc\n", "a\nb\nc\n", 0, 0)).toBeNull();
});

test("browser reconciliation preserves untouched bytes, directional selection and undo", () => {
  const base = "a\r\nb\rc\n";
  const change = textareaEdit(base, "a\nbee\nc\n", 5, 2)!;
  expect(change).toEqual({
    edit: { from: 4, to: 4, text: "ee" },
    selection: { anchor: 6, focus: 3 },
  });
  const session = new TextEditingSession(base);
  const edited = session.apply({ input: { type: "reconcile", base, ...change } });
  expect(edited.document).toBe("a\r\nbee\rc\n");
  expect(edited.state.selection).toEqual(change.selection);
  expect(session.apply({ input: { type: "command", action: { type: "undo" } } }).document).toBe(
    base,
  );
  const redone = session.apply({ input: { type: "command", action: { type: "redo" } } });
  expect(redone.document).toBe(edited.document);
  expect(redone.state.selection).toEqual(change.selection);
  session.dispose();
});

test("browser reconciliation changes whole surrogate pairs and rejects stale or read-only input", () => {
  const base = "x😀\r\ny";
  const change = textareaEdit(base, "x😁\ny", 3, 3)!;
  expect(change.edit).toEqual({ from: 1, to: 3, text: "😁" });
  const session = new TextEditingSession(base);
  const input = { type: "reconcile" as const, base, ...change };
  expect(session.apply({ input }, true).document).toBe(base);
  expect(session.apply({ input: { ...input, base: "stale" } }).handled).toBe(false);
  expect(session.apply({ input }).document).toBe("x😁\r\ny");
  session.dispose();
});
