import { expect, test } from "bun:test";
import { RichEditingSession } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const options = { policy: wordProcessorPolicy(() => false) };
function caret(owner: RichEditingSession, offset: number) {
  const snapshot = owner.snapshot();
  owner.apply({
    session: snapshot.session,
    baseRevision: snapshot.state.revision,
    command: { type: "select", selection: { anchor: offset, focus: offset } },
  });
}

test("caret decorations apply to a single composition commit and cancel without history", () => {
  const owner = new RichEditingSession("", options);
  owner.input({ type: "typing-mark", mark: "underline", enabled: true });
  owner.input({ type: "typing-mark", mark: "strikeThrough", enabled: true });
  owner.input({ type: "preedit", text: "仮", start: 1, length: 0 });
  expect(owner.snapshot().document.undo).toHaveLength(0);
  owner.input({ type: "cancel-composition" });
  expect(owner.snapshot().document.current.source).toBe("");
  owner.input({ type: "preedit", text: "確定", start: 2, length: 0 });
  const result = owner.input({ type: "commit-composition" });
  expect(result.document.current.html).toBe("<u><s>確定</s></u>");
  expect(result.document.undo).toHaveLength(1);
  expect(owner.input({ type: "undo" }).document.current.source).toBe("");
});

test("turning a semantic mark off splits inherited wrappers around typed text", () => {
  const source = '<p><u id="decoration"><a href="https://example.test/">ab</a></u></p>';
  const owner = new RichEditingSession(source, options);
  caret(owner, 1);
  owner.input({ type: "typing-mark", mark: "underline", enabled: false });
  const result = owner.input({ type: "insert-text", text: "X" });
  expect(result.document.current.html).toBe(
    '<p><u id="decoration"><a href="https://example.test/">a</a></u><a href="https://example.test/">X</a><u><a href="https://example.test/">b</a></u></p>',
  );
  expect(result.state.selection).toEqual({ anchor: 2, focus: 2 });
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("superscript replaces inherited subscript for typing without changing neighboring text", () => {
  const source = "<p><sub>ab</sub></p>";
  const owner = new RichEditingSession(source, options);
  caret(owner, 1);
  owner.input({ type: "typing-mark", mark: "superscript", enabled: true });
  const result = owner.input({ type: "insert-text", text: "X" });
  expect(result.document.current.html).toBe("<p><sub>a</sub><sup>X</sup><sub>b</sub></p>");
  expect(result.document.undo).toHaveLength(1);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});
