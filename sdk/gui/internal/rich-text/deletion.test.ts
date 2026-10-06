import { expect, test } from "bun:test";
import { RichEditingSession } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const options = { policy: wordProcessorPolicy(() => false) };
function selected(source: string, anchor: number, focus = anchor) {
  const owner = new RichEditingSession(source, options);
  const before = owner.snapshot();
  owner.apply({
    session: before.session,
    baseRevision: before.state.revision,
    command: { type: "select", selection: { anchor, focus } },
  });
  return owner;
}

test("keyboard deletion joins adjacent compatible paragraphs and retains inline marks", () => {
  for (const [offset, direction] of [
    [3, -1],
    [2, 1],
  ] as const) {
    const owner = selected("<p><b>ab</b></p><p><i>cd</i></p>", offset);
    const original = owner.snapshot().document.current;
    const result = owner.input({ type: "delete", direction });
    expect(result.document.current.html).toBe("<p><b>ab</b><i>cd</i></p>");
    expect(result.state.selection).toEqual({ anchor: 2, focus: 2 });
    expect(result.document.undo.map((entry) => entry.label)).toEqual(["Delete"]);
    expect(owner.input({ type: "undo" }).document.current).toBe(original);
  }
});

test("deletion preserves emoji clusters, browser accent behavior and directional undo", () => {
  for (const [source, caret, direction, expected] of [
    ["<p>a👩🏽‍💻b</p>", 8, -1, "<p>ab</p>"],
    ["<p>a👩🏽‍💻b</p>", 1, 1, "<p>ab</p>"],
    ["<p>ae\u0301b</p>", 3, -1, "<p>aeb</p>"],
    ["<p>ae\u0301b</p>", 1, 1, "<p>ab</p>"],
    ["<p>a🇺🇸b</p>", 3, -1, "<p>ab</p>"],
  ] as const) {
    const owner = selected(source, caret);
    expect(owner.input({ type: "delete", direction }).document.current.html).toBe(expected);
    expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
  }
  const owner = selected("<p><b>ab</b><i>cd</i></p>", 3, 1);
  expect(owner.input({ type: "delete", direction: -1 }).document.current.html).toBe(
    "<p><b>a</b><i>d</i></p>",
  );
  expect(owner.input({ type: "undo" }).state.selection).toEqual({ anchor: 3, focus: 1 });
});

test("empty edited paragraphs retain a caret line without changing unrelated empty blocks", () => {
  const owner = selected("<p>a</p><p></p>", 1);
  expect(owner.input({ type: "delete", direction: -1 }).document.current.html).toBe(
    "<p><br></p><p></p>",
  );
  expect(owner.snapshot().state.selection).toEqual({ anchor: 0, focus: 0 });
  const marked = selected("<p><b>a</b></p>", 1);
  expect(marked.input({ type: "delete", direction: -1 }).document.current.html).toBe(
    "<p><b><br></b></p>",
  );
});

test("unsupported structural conversion rejects atomically instead of deleting a paragraph", () => {
  for (const [source, offset] of [
    ["<p>ab</p><h2>cd</h2>", 3],
    ['<p style="color:red">ab</p><p>cd</p>', 3],
    ["<table><tr><td>ab</td><td>cd</td></tr></table>", 3],
  ] as const) {
    const owner = selected(source, offset);
    const before = owner.snapshot();
    expect(() => owner.input({ type: "delete", direction: -1 })).toThrow(
      "structural block conversion",
    );
    expect(owner.snapshot()).toEqual(before);
  }
});

test("cross-paragraph selections retain both partial endpoints and one directional undo step", () => {
  for (const [source, anchor, focus, html, caret] of [
    ["<p><b>ab</b></p><p><i>cd</i></p>", 1, 4, "<p><b>a</b><i>d</i></p>", 1],
    ["<p>ab</p><p>cd</p>", 2, 4, "<p>abd</p>", 2],
    ["<p>ab</p><p>cd</p><p>ef</p>", 7, 1, "<p>af</p>", 1],
    ["<p>ab</p><p>cd</p>", 0, 6, "<p><br></p>", 0],
    ["<p>a</p><p>b</p>", 0, 3, "<p><br></p>", 0],
    ["<p>ab</p><p>cd</p>", 0, 3, "<p>cd</p>", 0],
    ["<blockquote><p>ab</p><p>cd</p></blockquote>", 1, 4, "<blockquote><p>ad</p></blockquote>", 1],
    ["<ul><li>ab</li><li>cd</li></ul>", 1, 4, "<ul><li>ad</li></ul>", 1],
  ] as const) {
    const owner = selected(source, anchor, focus);
    const before = owner.snapshot().document.current;
    const deleted = owner.input({ type: "delete", direction: -1 });
    expect(deleted.document.current.html).toBe(html);
    expect(deleted.state.selection).toEqual({ anchor: caret, focus: caret });
    expect(deleted.document.undo.map((entry) => entry.label)).toEqual(["Delete"]);
    expect(owner.input({ type: "undo" }).document.current).toBe(before);
    expect(owner.input({ type: "redo" }).document.current).toBe(deleted.document.current);
  }
});

test("cross-block ranges requiring different surviving formatting reject without changing history", () => {
  for (const source of [
    '<p style="color:red">ab</p><p style="color:blue">cd</p>',
    "<p>ab</p><h2>cd</h2>",
    "<p>ab</p><blockquote><p>cd</p></blockquote>",
    "<table><tr><td>ab</td><td>cd</td></tr></table>",
  ]) {
    const owner = selected(source, 1, 4);
    const before = owner.snapshot();
    expect(() => owner.input({ type: "delete", direction: 1 })).toThrow(
      "structural block conversion",
    );
    expect(owner.snapshot()).toEqual(before);
  }
});
