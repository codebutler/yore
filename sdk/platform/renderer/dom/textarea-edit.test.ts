import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  textareaEdit,
  textareaProjection,
  textareaWindow,
  textareaWindowContainsSelection,
  textareaWindowEdit,
} from "./textarea-edit.ts";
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
  const change = requireFixture(
    textareaEdit(base, "a\nbee\nc\n", 5, 2),
    'textarea-edit.test.ts:21: expected textareaEdit(base, "a\\nbee\\nc\\n", 5, 2)',
  );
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
  const change = requireFixture(
    textareaEdit(base, "x😁\ny", 3, 3),
    'textarea-edit.test.ts:41: expected textareaEdit(base, "x😁\\ny", 3, 3)',
  );
  expect(change.edit).toEqual({ from: 1, to: 3, text: "😁" });
  const session = new TextEditingSession(base);
  const input = { type: "reconcile" as const, base, ...change };
  expect(session.apply({ input }, true).document).toBe(base);
  expect(session.apply({ input: { ...input, base: "stale" } }).handled).toBe(false);
  expect(session.apply({ input }).document).toBe("x😁\r\ny");
  session.dispose();
});

test("large documents keep a small textarea window and map edits to source offsets", () => {
  const document = "a".repeat(20_000) + "\r\n🙂" + "b".repeat(20_000);
  const focus = 20_002;
  const window = textareaWindow(document, focus);
  expect(window.text.length).toBeLessThanOrEqual(4_100);
  expect(window.from).toBeLessThan(focus);
  expect(window.to).toBeGreaterThan(focus);
  expect(textareaWindow(document, focus + 1, window)).toBe(window);
  const at = focus - window.from - 1; // Normalized CRLF is one byte shorter.
  const value = window.text.replace(/\r\n/g, "\n");
  const edited = value.slice(0, at) + "Z" + value.slice(at);
  const change = requireFixture(
    textareaWindowEdit(window, edited, at + 1, at + 1),
    "textarea-edit.test.ts:62: expected textareaWindowEdit(window, edited, at + 1, at + 1)",
  );
  expect(change.edit).toEqual({ from: focus, to: focus, text: "Z" });
  expect(change.selection).toEqual({ anchor: focus + 1, focus: focus + 1 });
  expect(textareaWindow(document, document.length).to).toBe(document.length);
});

test("native replacement covers a selection wider than the ordinary input window", () => {
  const document = "a".repeat(30_000);
  const anchor = 10_000;
  const focus = 15_760;
  const window = textareaWindow(document, focus, null, anchor);
  expect(window.from).toBeLessThanOrEqual(anchor);
  expect(window.to).toBeGreaterThanOrEqual(focus);
  expect(textareaWindowContainsSelection(window, anchor, focus)).toBe(true);
  const before = window.text.slice(0, anchor - window.from);
  const after = window.text.slice(focus - window.from);
  const change = requireFixture(
    textareaWindowEdit(window, before + "🙂" + after, before.length + 2, before.length + 2),
    'textarea-edit.test.ts:78: expected textareaWindowEdit( window, before + "🙂" + after, before.length + 2, before.length + 2, )',
  );
  expect(change.edit).toEqual({ from: anchor, to: focus, text: "🙂" });
  const session = new TextEditingSession(document);
  expect(session.apply({ input: { type: "reconcile", base: document, ...change } }).document).toBe(
    document.slice(0, anchor) + "🙂" + document.slice(focus),
  );
  session.dispose();
});

test("native reconciliation refuses a selection too large for the bounded input window", () => {
  const document = "a".repeat(100_000);
  const window = textareaWindow(document, 60_000, null, 20_000);
  expect(window.text.length).toBeLessThanOrEqual(4_100);
  expect(textareaWindowContainsSelection(window, 20_000, 60_000)).toBe(false);
});
