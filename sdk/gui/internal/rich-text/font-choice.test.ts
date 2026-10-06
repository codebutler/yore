import { expect, test } from "bun:test";
import { RichEditingSession } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const options = { policy: wordProcessorPolicy(() => false) };
const select = (owner: RichEditingSession, anchor: number, focus: number) => {
  const before = owner.snapshot();
  owner.apply({
    session: before.session,
    baseRevision: before.state.revision,
    command: { type: "select", selection: { anchor, focus } },
  });
};

test("font choices format selected leaves while retaining links and directional selection", () => {
  const source = '<p id="p"><a href="https://example.test"><b>abcd</b></a></p>';
  const owner = new RichEditingSession(source, options);
  select(owner, 3, 1);
  const result = owner.input({ type: "font-choice", choice: { family: "Times New Roman" } });
  expect(result.document.current.html).toBe(
    '<p id="p"><a href="https://example.test"><b>a<span style="font-family: &quot;Times New Roman&quot;">bc</span>d</b></a></p>',
  );
  expect(result.state.selection).toEqual({ anchor: 3, focus: 1 });
  expect(owner.input({ type: "font-choice", choice: { family: "Times New Roman" } }).document).toBe(
    result.document,
  );
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("font command no-ops recognize authored CSS, font shorthand and legacy FONT", () => {
  for (const source of [
    '<p style="font-family: Times New Roman">abc</p>',
    "<p style=\"font: italic 18px 'Times New Roman'\">abc</p>",
    '<font face="Times New Roman">abc</font>',
  ]) {
    const owner = new RichEditingSession(source, options);
    select(owner, 0, 3);
    const before = owner.snapshot().document;
    expect(
      owner.input({ type: "font-choice", choice: { family: "Times New Roman" } }).document,
    ).toBe(before);
  }
});

test("font size uses the existing seven-level contract and overrides inherited importance", () => {
  const owner = new RichEditingSession('<p style="font-size:small!important">abc</p>', options);
  select(owner, 0, 3);
  const result = owner.input({ type: "font-choice", choice: { size: 5 } });
  expect(result.document.current.html).toBe(
    '<p style="font-size:small!important"><span style="font-size: x-large">abc</span></p>',
  );
  expect(owner.input({ type: "font-choice", choice: { size: 5 } }).document).toBe(result.document);
});

test("caret family and size apply to typing and composition without formatting history entries", () => {
  const owner = new RichEditingSession("", options);
  owner.input({ type: "font-choice", choice: { family: "Arial" } });
  owner.input({ type: "font-choice", choice: { size: 4 } });
  expect(owner.snapshot().document.undo).toHaveLength(0);
  const typed = owner.input({ type: "insert-text", text: "A" });
  expect(typed.document.current.html).toBe(
    '<span style="font-family: &quot;Arial&quot;; font-size: large">A</span>',
  );
  owner.input({ type: "preedit", text: "日", start: 1, length: 0 });
  owner.input({ type: "cancel-composition" });
  expect(owner.snapshot().document.current.html).toBe(typed.document.current.html);
  owner.input({ type: "preedit", text: "日本", start: 2, length: 0 });
  const committed = owner.input({ type: "commit-composition" });
  expect(committed.state.text).toBe("A日本");
  expect(committed.document.current.html).toContain("font-size: large");
  expect(committed.document.undo).toHaveLength(2);
  expect(owner.input({ type: "undo" }).document.current.html).toBe(typed.document.current.html);
});

test("invalid family and size commands do not change pending state or the document", () => {
  const owner = new RichEditingSession("abc", options);
  const before = owner.snapshot();
  expect(() => owner.input({ type: "font-choice", choice: { family: "bad\nname" } })).toThrow(
    "font family",
  );
  expect(() => owner.input({ type: "font-choice", choice: { size: 8 } })).toThrow("font size");
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().typingFont).toBe(before.typingFont);
});

test("font comparisons distinguish author revert from inline-layer revert", () => {
  for (const [keyword, changes] of [
    ["revert", true],
    ["revert-layer", false],
  ] as const) {
    const owner = new RichEditingSession(
      `<p style="font-family:monospace"><font face="Arial" style="font-family:${keyword}">abc</font></p>`,
      options,
    );
    select(owner, 0, 3);
    const before = owner.snapshot().document;
    const after = owner.input({ type: "font-choice", choice: { family: "Arial" } }).document;
    expect(after !== before).toBe(changes);
  }
});

test("font comparisons respect code defaults and quoted generic family names", () => {
  const code = new RichEditingSession('<p style="font-family:serif"><code>abc</code></p>', options);
  select(code, 0, 3);
  expect(
    code.input({ type: "font-choice", choice: { family: "serif" } }).document.current.html,
  ).toContain('<span style="font-family: serif">abc</span>');
  const literal = new RichEditingSession(
    '<p style="font-family:&quot;serif&quot;">abc</p>',
    options,
  );
  select(literal, 0, 3);
  expect(
    literal.input({ type: "font-choice", choice: { family: "serif" } }).document.current.html,
  ).toContain('<span style="font-family: serif">abc</span>');
});
