import { expect, test } from "bun:test";
import { RichEditingSession, type RichEditingCommand } from "./session.ts";
import { richParagraphFormatState } from "./paragraph-state.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const options = { policy: wordProcessorPolicy(() => false) };
const apply = (owner: RichEditingSession, command: RichEditingCommand) => {
  const before = owner.snapshot();
  return owner.apply({ session: before.session, baseRevision: before.state.revision, command });
};

test("paragraph formatting retains inline content, attributes and directional selection in one undo", () => {
  const source = '<P id="a"><b>one</b></P><p><a href="https://example.com">two</a></p>';
  const owner = new RichEditingSession(source, options);
  apply(owner, { type: "select", selection: { anchor: 7, focus: 0 } });
  const formatted = owner.input({ type: "format-block", tag: "H2" });
  expect(formatted.document.current.html).toBe(
    '<h2 id="a"><b>one</b></h2><h2><a href="https://example.com">two</a></h2>',
  );
  expect(formatted.state.selection).toEqual({ anchor: 7, focus: 0 });
  expect(formatted.document.undo.map((entry) => entry.label)).toEqual(["Paragraph format"]);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
  const before = owner.snapshot();
  expect(owner.input({ type: "format-block", tag: "P" }).document).toBe(before.document);
  expect(owner.input({ type: "redo" }).document.current.html).toBe(formatted.document.current.html);
});

test("an exact empty paragraph caret formats only its table cell", () => {
  const owner = new RichEditingSession(
    "<table><tr><td><p></p></td><td><p></p></td></tr></table>",
    options,
  );
  const point = { path: [0, 0, 0, 1, 0], offset: 0 };
  apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
  const formatted = owner.input({ type: "format-block", tag: "H1" });
  expect(formatted.document.current.html).toBe(
    "<table><tbody><tr><td><p></p></td><td><h1></h1></td></tr></tbody></table>",
  );
  expect(formatted.document.current.treeSelection).toEqual({ anchor: point, focus: point });
});

test("mixed root text normalizes in the same history step and remaps selected text", () => {
  const source = "root<p>paragraph</p>";
  const owner = new RichEditingSession(source, options);
  apply(owner, { type: "select", selection: { anchor: 10, focus: 0 } });
  const formatted = owner.input({ type: "format-block", tag: "H1" });
  expect(formatted.document.current.html).toBe("<h1>root</h1><h1>paragraph</h1>");
  expect(formatted.state.selection).toEqual({ anchor: 11, focus: 0 });
  expect(formatted.document.undo.length).toBe(1);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("bare list text gains a paragraph without changing list identity or nested lists", () => {
  const source = '<ul><li id="item">one<ul><li>nested</li></ul>tail</li></ul>';
  const owner = new RichEditingSession(source, options);
  apply(owner, { type: "select", selection: { anchor: 2, focus: 1 } });
  const formatted = owner.input({ type: "format-block", tag: "H2" });
  expect(formatted.document.current.html).toBe(
    '<ul><li id="item"><h2>one</h2><ul><li>nested</li></ul>tail</li></ul>',
  );
  expect(formatted.state.selection).toEqual({ anchor: 2, focus: 1 });
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("an empty document and empty cell retain an insertion caret after normalization", () => {
  for (const fixture of [
    { source: "", path: [], expected: "<h3></h3>" },
    {
      source: "<table><tr><td></td><td></td></tr></table>",
      path: [0, 0, 0, 1],
      expected: "<table><tbody><tr><td></td><td><h3></h3></td></tr></tbody></table>",
    },
  ]) {
    const owner = new RichEditingSession(fixture.source, options);
    const point = { path: fixture.path, offset: 0 };
    apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
    expect(owner.input({ type: "format-block", tag: "H3" }).document.current.html).toBe(
      fixture.expected,
    );
    expect(owner.input({ type: "insert-text", text: "X" }).document.current.html).toBe(
      fixture.expected.replace("<h3></h3>", "<h3>X</h3>"),
    );
    owner.input({ type: "undo" });
    expect(owner.input({ type: "undo" }).document.current.source).toBe(fixture.source);
  }
});

test("normalizing one root line consumes its separator without formatting the next line", () => {
  const owner = new RichEditingSession("one<br>two", options);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 2 } });
  const formatted = owner.input({ type: "format-block", tag: "H2" });
  expect(formatted.document.current.html).toBe("<h2>one</h2>two");
  expect(formatted.state.selection).toEqual({ anchor: 1, focus: 2 });
  expect(owner.input({ type: "undo" }).document.current.source).toBe("one<br>two");
});

test("a container caret after a root line break formats only the following line", () => {
  const owner = new RichEditingSession("one<br>two", options);
  const point = { path: [], offset: 2 };
  apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
  expect(owner.input({ type: "format-block", tag: "H2" }).document.current.html).toBe(
    "one<br><h2>two</h2>",
  );
});

test("nested inline line splitting preserves emphasis, links and unique IDs", () => {
  const source = '<span id="owned"><a href="https://example.com"><b>one<br>two</b></a></span>';
  const owner = new RichEditingSession(source, options);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 2 } });
  const formatted = owner.input({ type: "format-block", tag: "H2" });
  expect(formatted.document.current.html).toBe(
    '<h2><span id="owned"><a href="https://example.com"><b>one</b></a></span></h2><span><a href="https://example.com"><b>two</b></a></span>',
  );
  expect(formatted.state.selection).toEqual({ anchor: 1, focus: 2 });
  expect(formatted.document.undo.length).toBe(1);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("an inline container caret after BR stays on the following line when formatting", () => {
  const owner = new RichEditingSession('<span id="owned"><b>one<br>two</b></span>', options);
  const point = { path: [0, 0], offset: 2 };
  apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
  const formatted = owner.input({ type: "format-block", tag: "H2" });
  expect(formatted.document.current.html).toBe(
    '<span id="owned"><b>one</b></span><br><h2><span><b>two</b></span></h2>',
  );
  expect(owner.input({ type: "insert-text", text: "X" }).document.current.html).toBe(
    '<span id="owned"><b>one</b></span><br><h2><span><b>Xtwo</b></span></h2>',
  );
});

test("a root end caret survives lifting nested line breaks", () => {
  const owner = new RichEditingSession("<b>one<br>two</b>", options);
  const point = { path: [], offset: 1 };
  apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
  expect(owner.input({ type: "format-block", tag: "H2" }).document.current.html).toBe(
    "<b>one</b><br><h2><b>two</b></h2>",
  );
  expect(owner.input({ type: "insert-text", text: "X" }).document.current.html).toBe(
    "<b>one</b><br><h2><b>two</b>X</h2>",
  );
});

test("formatting a line in an existing paragraph creates valid sibling blocks", () => {
  const source = '<p id="paragraph" class="kept"><b>one<br>two</b></p>';
  const owner = new RichEditingSession(source, options);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 2 } });
  const formatted = owner.input({ type: "format-block", tag: "H2" });
  expect(formatted.document.current.html).toBe(
    '<h2 id="paragraph" class="kept"><b>one</b></h2><p class="kept"><b>two</b></p>',
  );
  const reopened = new RichEditingSession(formatted.document.current.html, options);
  expect(reopened.snapshot().document.current.html).toBe(formatted.document.current.html);
  expect(formatted.document.undo.length).toBe(1);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("repeating the current paragraph format preserves authored line breaks", () => {
  const owner = new RichEditingSession('<P id="p">one<br>two</P>', options);
  const before = owner.snapshot();
  const unchanged = owner.input({ type: "format-block", tag: "P" });
  expect(unchanged.document).toBe(before.document);
});

test("paragraph splitting retains empty lines as caret-bearing blocks", () => {
  const source = "<p>one<br><br>two</p>";
  const owner = new RichEditingSession(source, options);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 2 } });
  const formatted = owner.input({ type: "format-block", tag: "H2" });
  expect(formatted.document.current.html).toBe("<h2>one</h2><p><br></p><p>two</p>");
  expect(formatted.state.text).toBe("one\n\ntwo\n");
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("paragraph alignment preserves unrelated styles and replaces important alignment", () => {
  const source = '<p id="p" style="color:red;text-align:right!important">one<br>two</p>';
  const owner = new RichEditingSession(source, options);
  apply(owner, { type: "select", selection: { anchor: 2, focus: 1 } });
  const aligned = owner.input({ type: "align-block", alignment: "center" });
  expect(aligned.document.current.html).toBe(
    '<p id="p" style="color:red;text-align:center!important">one<br>two</p>',
  );
  expect(aligned.state.selection).toEqual({ anchor: 2, focus: 1 });
  expect(aligned.document.undo.map((entry) => entry.label)).toEqual(["Paragraph alignment"]);
  expect(owner.input({ type: "align-block", alignment: "center" }).document).toBe(aligned.document);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("alignment normalizes bare list text without retagging the list", () => {
  const owner = new RichEditingSession('<ul><li id="item">one</li></ul>', options);
  const aligned = owner.input({ type: "align-block", alignment: "right" });
  expect(aligned.document.current.html).toBe(
    '<ul><li id="item"><p style="text-align:right">one</p></li></ul>',
  );
  expect(aligned.document.undo.length).toBe(1);
});

test("alignment wins over important all while preserving other declarations", () => {
  const owner = new RichEditingSession(
    '<p style="all:initial!important;--custom:blue;color:var(--custom)">one</p>',
    options,
  );
  const aligned = owner.input({ type: "align-block", alignment: "center" });
  expect(aligned.document.current.html).toBe(
    '<p style="all:initial!important;--custom:blue;color:var(--custom);text-align:center!important">one</p>',
  );
});

test("paragraph commands resolve exact root boundaries without moving the caret", () => {
  for (const offset of [0, 1, 2]) {
    const owner = new RichEditingSession('<p id="first">one</p><p id="second">two</p>', options);
    const point = { path: [], offset };
    apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
    const aligned = owner.input({ type: "align-block", alignment: "center" });
    expect(aligned.document.current.html).toBe(
      offset === 0
        ? '<p id="first" style="text-align:center">one</p><p id="second">two</p>'
        : '<p id="first">one</p><p id="second" style="text-align:center">two</p>',
    );
    expect(aligned.document.current.treeSelection).toEqual({ anchor: point, focus: point });
  }
});

test("a cell container boundary formats its own paragraph", () => {
  const owner = new RichEditingSession(
    "<table><tr><td><p>one</p></td><td><p>two</p></td></tr></table>",
    options,
  );
  const point = { path: [0, 0, 0, 1], offset: 0 };
  apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
  const formatted = owner.input({ type: "format-block", tag: "H2" });
  expect(formatted.document.current.html).toBe(
    "<table><tbody><tr><td><p>one</p></td><td><h2>two</h2></td></tr></tbody></table>",
  );
  expect(formatted.document.current.treeSelection).toEqual({ anchor: point, focus: point });
});

test("Quote is a paragraph style: a paragraph becomes a quote and back, and reports it", () => {
  const owner = new RichEditingSession("<p>one</p><p>two</p>", options);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
  const quoted = owner.input({ type: "format-block", tag: "BLOCKQUOTE" });
  expect(quoted.document.current.html).toBe("<blockquote>one</blockquote><p>two</p>");
  expect(richParagraphFormatState(quoted.document.current).tag).toBe("BLOCKQUOTE");
  const plain = owner.input({ type: "format-block", tag: "P" });
  expect(plain.document.current.html).toBe("<p>one</p><p>two</p>");
  // A quote holding paragraphs keeps them: its paragraphs are what is styled.
  const nested = new RichEditingSession("<blockquote><p>a</p><p>b</p></blockquote>", options);
  apply(nested, { type: "select", selection: { anchor: 0, focus: 0 } });
  expect(nested.input({ type: "format-block", tag: "H2" }).document.current.html).toBe(
    "<blockquote><h2>a</h2><p>b</p></blockquote>",
  );
});
