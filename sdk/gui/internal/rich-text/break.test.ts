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

test("paragraph breaks split inline ancestry and restore source plus selection in one undo", () => {
  for (const [source, at, html, caret] of [
    ["<p>abcd</p>", 2, "<p>ab</p><p>cd</p>", 3],
    ["<p><b>ab</b><i>cd</i></p>", 1, "<p><b>a</b></p><p><b>b</b><i>cd</i></p>", 2],
    ["<p><b>ab</b><i>cd</i></p>", 2, "<p><b>ab</b></p><p><i>cd</i></p>", 3],
    ["<p>ab</p>", 0, "<p><br></p><p>ab</p>", 1],
    ["<p>ab</p>", 2, "<p>ab</p><p><br></p>", 3],
    ["<p><b>ab</b></p>", 2, "<p><b>ab</b></p><p><b><br></b></p>", 3],
    ["<h2>ab</h2>", 2, "<h2>ab</h2><div><br></div>", 3],
    ["<ul><li>ab</li></ul>", 1, "<ul><li>a</li><li>b</li></ul>", 2],
    ["abc", 1, "a<div>bc</div>", 1],
    ["", 0, "<div><br></div><div><br></div>", 1],
  ] as const) {
    const owner = selected(source, at);
    const before = owner.snapshot().document.current;
    const result = owner.input({ type: "break", kind: "paragraph" });
    expect(result.document.current.html).toBe(html);
    expect(result.state.selection).toEqual({ anchor: caret, focus: caret });
    expect(result.document.undo.map((entry) => entry.label)).toEqual(["Paragraph"]);
    expect(owner.input({ type: "undo" }).document.current).toBe(before);
  }
});

test("line breaks preserve inline marks and supply a terminal caret placeholder", () => {
  for (const [source, at, html, caret] of [
    ["<p>abcd</p>", 2, "<p>ab<br>cd</p>", 3],
    ["<p><b>ab</b></p>", 1, "<p><b>a<br>b</b></p>", 2],
    ["<p>ab</p>", 2, "<p>ab<br><br></p>", 3],
    ["<ul><li><br></li></ul>", 0, "<ul><li><br><br></li></ul>", 1],
    ["", 0, "<br><br>", 1],
  ] as const) {
    const result = selected(source, at).input({ type: "break", kind: "line" });
    expect(result.document.current.html).toBe(html);
    expect(result.state.selection.focus).toBe(caret);
  }
});

test("Enter replacing a reverse cross-paragraph selection remains one transaction", () => {
  const owner = selected("<p>ab</p><p>cd</p>", 4, 1);
  const before = owner.snapshot().document.current;
  const result = owner.input({ type: "break", kind: "paragraph" });
  expect(result.document.current.html).toBe("<p>a</p><p>d</p>");
  expect(result.document.undo.map((entry) => entry.label)).toEqual(["Paragraph"]);
  expect(owner.input({ type: "undo" }).document.current).toBe(before);
});

test("table splitting rejects before document publication", () => {
  for (const source of ["<table><tr><td>ab</td></tr></table>"]) {
    const owner = selected(source, 0);
    const before = owner.snapshot();
    expect(() => owner.input({ type: "break", kind: "paragraph" })).toThrow();
    expect(owner.snapshot()).toEqual(before);
  }
});

test("splitting keeps IDs unique and can establish a caret line in an empty paragraph", () => {
  for (const at of [0, 1, 2]) {
    const owner = selected('<p id="p"><b id="b">ab</b></p>', at);
    const html = owner.input({ type: "break", kind: "paragraph" }).document.current.html;
    expect(html.match(/id="p"/g)).toHaveLength(1);
    expect(html.match(/id="b"/g)).toHaveLength(1);
  }
  expect(selected("abc", 0).input({ type: "break", kind: "paragraph" }).document.current.html).toBe(
    "<div><br></div>abc",
  );
  for (const kind of ["paragraph", "line"] as const) {
    const owner = selected("<p></p>", 0);
    const result = owner.input({ type: "break", kind });
    expect(result.document.current.html).toBe(
      kind === "paragraph" ? "<p><br></p><p><br></p>" : "<p><br><br></p>",
    );
    expect(result.state.selection.focus).toBe(1);
    expect(owner.input({ type: "undo" }).document.current.source).toBe("<p></p>");
  }
});

test("Enter exits empty list items and outdents nested items in one history step", () => {
  for (const [source, at, html, caret] of [
    ["<ul><li><br></li></ul>", 0, "<div><br></div>", 0],
    [
      "<ul><li>a</li><li><br></li><li>b</li></ul>",
      2,
      "<ul><li>a</li></ul><div><br></div><ul><li>b</li></ul>",
      2,
    ],
    [
      '<ol start="4"><li>a</li><li><br></li><li>b</li></ol>',
      2,
      '<ol start="4"><li>a</li></ol><div><br></div><ol start="4"><li>b</li></ol>',
      2,
    ],
    [
      "<blockquote><ul><li><br></li></ul></blockquote>",
      0,
      "<blockquote><div><br></div></blockquote>",
      0,
    ],
    [
      "<ul><li>a<ul><li><br></li></ul></li><li>b</li></ul>",
      1,
      "<ul><li>a</li><li><br></li><li>b</li></ul>",
      2,
    ],
    [
      "<ul><li>a<ul><li>x</li><li><br></li><li>y</li></ul></li><li>b</li></ul>",
      3,
      "<ul><li>a</li><ul><li>x</li></ul><li><br></li><ul><li>y</li></ul><li>b</li></ul>",
      4,
    ],
  ] as const) {
    const owner = selected(source, at);
    if (source.includes("a<ul>")) {
      const snapshot = owner.snapshot();
      const point = { path: [0, 0, 1, source.includes("<li>x</li>") ? 1 : 0], offset: 0 };
      owner.apply({
        session: snapshot.session,
        baseRevision: snapshot.state.revision,
        command: { type: "select-tree", selection: { anchor: point, focus: point } },
      });
    }
    const before = owner.snapshot().document.current;
    const result = owner.input({ type: "break", kind: "paragraph" });
    expect(result.document.current.html).toBe(html);
    expect(result.state.selection.focus).toBe(caret);
    expect(result.document.undo.map((entry) => entry.label)).toEqual(["Paragraph"]);
    expect(owner.input({ type: "undo" }).document.current).toBe(before);
    expect(owner.input({ type: "redo" }).document.current).toBe(result.document.current);
  }
});
