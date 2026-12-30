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

test("caret underline removal preserves inline CSS strike-through and link attributes", () => {
  const source =
    '<p><a href="https://example.test/" style="text-decoration: underline line-through wavy red !important">ab</a></p>';
  const owner = new RichEditingSession(source, options);
  caret(owner, 1);
  owner.input({ type: "typing-mark", mark: "underline", enabled: false });
  const result = owner.input({ type: "insert-text", text: "X" });
  expect(result.document.current.html).toContain(
    'text-decoration-line:line-through!important">X</a>',
  );
  expect(result.document.current.html.match(/href=/g)).toHaveLength(3);
  expect(result.document.current.html).not.toContain("<span");
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("an explicit CSS none on U does not suppress a new underline intention", () => {
  const owner = new RichEditingSession('<u style="text-decoration:none">ab</u>', options);
  caret(owner, 1);
  owner.input({ type: "typing-mark", mark: "underline", enabled: true });
  expect(owner.input({ type: "insert-text", text: "X" }).document.current.html).toBe(
    '<u style="text-decoration:none">a<u>X</u>b</u>',
  );
});

test("unresolved decoration removal rejects atomically instead of silently retaining it", () => {
  const owner = new RichEditingSession(
    '<span style="text-decoration:var(--decoration)">ab</span>',
    options,
  );
  caret(owner, 1);
  owner.input({ type: "typing-mark", mark: "underline", enabled: false });
  const before = owner.snapshot();
  expect(() => owner.input({ type: "insert-text", text: "X" })).toThrow(
    "requires resolved inline CSS",
  );
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().state).toEqual(before.state);
});

test("typing with a look switched on puts the letters in one span, typed or composed", () => {
  for (const composed of [false, true]) {
    const owner = new RichEditingSession("<p>ab</p>", options);
    caret(owner, 1);
    owner.input({ type: "format-font", mark: "bold" });
    owner.input({ type: "typing-mark", mark: "underline", enabled: true });
    for (const letter of "wxyz") {
      if (composed) {
        owner.input({ type: "preedit", text: letter, start: 1, length: 0 });
        owner.input({ type: "commit-composition", text: letter });
      } else owner.input({ type: "insert-text", text: letter });
    }
    const typed = owner.snapshot();
    expect(typed.document.current.html).toBe(
      '<p>a<span style="font-weight:bold"><u>wxyz</u></span>b</p>',
    );
    expect(typed.state.selection).toEqual({ anchor: 5, focus: 5 });
    // Letters typed in one go are one step, each composition one of its own.
    expect(typed.document.undo).toHaveLength(composed ? 4 : 1);
    expect(owner.input({ type: "undo" }).document.current.html).toBe(
      composed ? '<p>a<span style="font-weight:bold"><u>wxy</u></span>b</p>' : "<p>ab</p>",
    );
  }
});

test("a look switched off again while typing ends there", () => {
  const owner = new RichEditingSession("<p></p>", options);
  owner.input({ type: "format-font", mark: "bold" });
  owner.input({ type: "insert-text", text: "a" });
  owner.input({ type: "insert-text", text: "b" });
  owner.input({ type: "format-font", mark: "bold" });
  owner.input({ type: "insert-text", text: "c" });
  expect(owner.input({ type: "insert-text", text: "d" }).document.current.html).toBe(
    '<p><span style="font-weight:bold">ab<span style="font-weight:normal">cd</span></span></p>',
  );
});
