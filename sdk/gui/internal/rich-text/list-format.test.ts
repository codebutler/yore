import { expect, test } from "bun:test";
import { richListKind } from "./list-format.ts";
import { RichEditingSession } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const options = { policy: wordProcessorPolicy(() => false) };
const select = (owner: RichEditingSession, anchor: number, focus: number) => {
  const before = owner.snapshot();
  return owner.apply({
    session: before.session,
    baseRevision: before.state.revision,
    command: { type: "select", selection: { anchor, focus } },
  });
};

test("list creation keeps paragraph identity, emphasis and directional selection in one undo", () => {
  const source = '<P id="one"><b>one</b></P><h2>two</h2><p>three</p>';
  const owner = new RichEditingSession(source, options);
  select(owner, 7, 0);
  const created = owner.input({ type: "create-list", kind: "OL" });
  expect(created.document.current.html).toBe(
    '<ol><li><p id="one"><b>one</b></p></li><li><h2>two</h2></li></ol><p>three</p>',
  );
  expect(created.state.selection).toEqual({ anchor: 7, focus: 0 });
  expect(created.document.undo.map((entry) => entry.label)).toEqual(["Numbered list"]);
  expect(owner.input({ type: "create-list", kind: "OL" }).document).toBe(created.document);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("list creation stays within table cells", () => {
  const owner = new RichEditingSession(
    "<table><tr><td><p>one</p></td><td><p>two</p></td></tr></table>",
    options,
  );
  select(owner, 0, 7);
  const created = owner.input({ type: "create-list", kind: "UL" });
  expect(created.document.current.html).toBe(
    "<table><tbody><tr><td><ul><li><p>one</p></li></ul></td><td><ul><li><p>two</p></li></ul></td></tr></tbody></table>",
  );
});

test("an empty list keeps a typing caret through whole-list conversion", () => {
  const owner = new RichEditingSession("", options);
  owner.input({ type: "create-list", kind: "UL" });
  const typed = owner.input({ type: "insert-text", text: "item" });
  expect(typed.document.current.html).toBe("<ul><li><p>item</p></li></ul>");
  expect(owner.input({ type: "create-list", kind: "OL" }).document.current.html).toBe(
    "<ol><li><p>item</p></li></ol>",
  );
  expect(owner.input({ type: "undo" }).document.current.html).toBe(typed.document.current.html);
  owner.input({ type: "undo" });
  expect(owner.input({ type: "undo" }).document.current.source).toBe("");
});

test("Enter in a newly created list splits items and an empty item exits", () => {
  const owner = new RichEditingSession("", options);
  owner.input({ type: "create-list", kind: "UL" });
  owner.input({ type: "insert-text", text: "one" });
  owner.input({ type: "break", kind: "paragraph" });
  const second = owner.input({ type: "insert-text", text: "two" });
  expect(second.document.current.html).toBe("<ul><li><p>one</p></li><li><p>two<br></p></li></ul>");
  owner.input({ type: "break", kind: "paragraph" });
  const exited = owner.input({ type: "break", kind: "paragraph" });
  expect(exited.document.current.html).toBe(
    "<ul><li><p>one</p></li><li><p>two</p></li></ul><div><p><br></p></div>",
  );
});

test("typing after leaving a paragraph-containing list stays in the new paragraph", () => {
  const owner = new RichEditingSession("", options);
  owner.input({ type: "create-list", kind: "UL" });
  owner.input({ type: "break", kind: "paragraph" });
  expect(owner.input({ type: "insert-text", text: "outside" }).document.current.html).toBe(
    "<div><p>outside<br></p></div>",
  );
});

test("whole-list conversion preserves bare items, IDs and source undo", () => {
  const source =
    '<OL id="list" class="kept" start="5" reversed><li id="a"><b>one</b></li><li value="2">two</li></OL>';
  const owner = new RichEditingSession(source, options);
  select(owner, 7, 0);
  const converted = owner.input({ type: "create-list", kind: "UL" });
  expect(converted.document.current.html).toBe(
    '<ul id="list" class="kept"><li id="a"><b>one</b></li><li value="2">two</li></ul>',
  );
  expect(converted.state.selection).toEqual({ anchor: 7, focus: 0 });
  expect(converted.document.undo.length).toBe(1);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("partial list conversion changes only the selected item", () => {
  const owner = new RichEditingSession("<ul><li>one</li><li>two</li></ul>", options);
  select(owner, 1, 2);
  const before = owner.snapshot();
  expect(owner.input({ type: "create-list", kind: "OL" }).document.current.html).toBe(
    "<ol><li>one</li></ol><ul><li>two</li></ul>",
  );
  expect(owner.input({ type: "undo" }).document.current.source).toBe(
    before.document.current.source,
  );
});

test("nested conversion targets original lists even when paragraph normalization changes paths", () => {
  const source =
    '<ul id="outer"><li>intro<b>bold</b><ul id="inner"><li>one</li><li>two</li></ul></li></ul>';
  const owner = new RichEditingSession(source, options);
  select(owner, 0, owner.snapshot().state.text.length);
  const converted = owner.input({ type: "create-list", kind: "OL" });
  expect(converted.document.current.html).toBe(
    '<ol id="outer"><li>intro<b>bold</b><ol id="inner"><li>one</li><li>two</li></ol></li></ol>',
  );
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("partial numbered-list conversion preserves trailing ordinals and unique IDs", () => {
  const source = '<ol id="numbers" start="5"><li>a</li><li value="10">b</li><li>c</li></ol>';
  const owner = new RichEditingSession(source, options);
  select(owner, 2, 3);
  const converted = owner.input({ type: "create-list", kind: "UL" });
  expect(converted.document.current.html).toBe(
    '<ol id="numbers" start="5"><li>a</li></ol><ul><li value="10">b</li></ul><ol start="11"><li>c</li></ol>',
  );
  expect(converted.state.selection).toEqual({ anchor: 2, focus: 3 });
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("reversed fragments retain their original implicit numbering", () => {
  const owner = new RichEditingSession("<ol reversed><li>a</li><li>b</li><li>c</li></ol>", options);
  select(owner, 2, 3);
  expect(owner.input({ type: "create-list", kind: "UL" }).document.current.html).toBe(
    '<ol reversed="" start="3"><li>a</li></ol><ul><li>b</li></ul><ol reversed="" start="1"><li>c</li></ol>',
  );
});

test("partial list removal preserves item attributes and trailing numbering", () => {
  const source =
    '<ol id="numbers" start="5"><li>a</li><li id="item" style="color:red" value="10">b</li><li>c</li></ol>';
  const owner = new RichEditingSession(source, options);
  select(owner, 2, 3);
  const removed = owner.input({ type: "remove-list" });
  expect(removed.document.current.html).toBe(
    '<ol id="numbers" start="5"><li>a</li></ol><div><div id="item" style="color:red">b</div></div><ol start="11"><li>c</li></ol>',
  );
  expect(removed.state.selection).toEqual({ anchor: 2, focus: 3 });
  expect(removed.document.undo.map((entry) => entry.label)).toEqual(["Remove list"]);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("removing a whole list preserves container identity and formatting", () => {
  const owner = new RichEditingSession(
    '<ul id="list" class="kept"><li id="item"><p><b>one</b></p></li></ul>',
    options,
  );
  expect(owner.input({ type: "remove-list" }).document.current.html).toBe(
    '<div id="list" class="kept"><div id="item"><p><b>one</b></p></div></div>',
  );
  const before = owner.snapshot();
  expect(owner.input({ type: "remove-list" }).document).toBe(before.document);
});

test("removing lists across ordinary paragraphs preserves the surrounding content", () => {
  const source = '<p id="before">before</p><ul><li><b>item</b></li></ul><p id="after">after</p>';
  const owner = new RichEditingSession(source, options);
  select(owner, owner.snapshot().state.text.length, 0);
  const removed = owner.input({ type: "remove-list" });
  expect(removed.document.current.html).toBe(
    '<p id="before">before</p><div><div><b>item</b></div></div><p id="after">after</p>',
  );
  expect(removed.state.selection).toEqual({ anchor: removed.state.text.length, focus: 0 });
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("removing an empty list retains its structural insertion caret", () => {
  const owner = new RichEditingSession("", options);
  owner.input({ type: "create-list", kind: "UL" });
  owner.input({ type: "remove-list" });
  const typed = owner.input({ type: "insert-text", text: "outside" });
  expect(typed.document.current.html).toBe("<div><div><p>outside</p></div></div>");
  const reopened = new RichEditingSession(typed.document.current.html, options);
  expect(reopened.snapshot().document.current.html).toBe(typed.document.current.html);
});

test("list toggle creates, converts and removes through one shared history", () => {
  const source = '<p id="item">one</p>';
  const owner = new RichEditingSession(source, options);
  expect(owner.input({ type: "toggle-list", kind: "UL" }).document.current.html).toBe(
    '<ul><li><p id="item">one</p></li></ul>',
  );
  expect(owner.input({ type: "toggle-list", kind: "OL" }).document.current.html).toBe(
    '<ol><li><p id="item">one</p></li></ol>',
  );
  const removed = owner.input({ type: "toggle-list", kind: "OL" });
  expect(removed.document.current.html).toBe('<div><div><p id="item">one</p></div></div>');
  expect(removed.document.undo.map((entry) => entry.label)).toEqual([
    "Bulleted list",
    "Numbered list",
    "Remove list",
  ]);
  owner.input({ type: "undo" });
  owner.input({ type: "undo" });
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("toggling a partial list removes only selected markers and retains numbering", () => {
  const owner = new RichEditingSession(
    '<ol start="8"><li>a</li><li>b</li><li>c</li></ol>',
    options,
  );
  select(owner, 3, 2);
  const removed = owner.input({ type: "toggle-list", kind: "OL" });
  expect(removed.document.current.html).toBe(
    '<ol start="8"><li>a</li></ol><div><div>b</div></div><ol start="10"><li>c</li></ol>',
  );
  expect(removed.state.selection).toEqual({ anchor: 3, focus: 2 });
});

test("list state handles bare items, nested kinds and mixed selections without mutation", () => {
  const owner = new RichEditingSession("<ul><li>a<ol><li>b</li></ol></li></ul><p>c</p>", options);
  select(owner, 0, 1);
  expect(richListKind(owner.snapshot().document.current)).toBe("UL");
  const nested = owner.snapshot().state.text.indexOf("b");
  select(owner, nested, nested + 1);
  expect(richListKind(owner.snapshot().document.current)).toBe("OL");
  select(owner, owner.snapshot().state.text.length, 0);
  const before = owner.snapshot().document;
  expect(richListKind(before.current)).toBeNull();
  expect(owner.snapshot().document).toBe(before);
});

test("Enter splits a multi-paragraph item in document order with unique IDs", () => {
  const source = '<ul><li id="item"><p id="one">abcd</p><p id="two">tail</p></li></ul>';
  const owner = new RichEditingSession(source, options);
  select(owner, 2, 2);
  const split = owner.input({ type: "break", kind: "paragraph" });
  expect(split.document.current.html).toBe(
    '<ul><li id="item"><p id="one">ab</p></li><li><p>cd</p><p id="two">tail</p></li></ul>',
  );
  expect(owner.input({ type: "insert-text", text: "X" }).document.current.html).toBe(
    '<ul><li id="item"><p id="one">ab</p></li><li><p>Xcd</p><p id="two">tail</p></li></ul>',
  );
  owner.input({ type: "undo" });
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("Enter in the last paragraph leaves earlier paragraphs in the original item", () => {
  const owner = new RichEditingSession("<ol><li><p>first</p><p>tail</p></li></ol>", options);
  const at = owner.snapshot().state.text.indexOf("tail") + 2;
  select(owner, at, at);
  expect(owner.input({ type: "break", kind: "paragraph" }).document.current.html).toBe(
    "<ol><li><p>first</p><p>ta</p></li><li><p>il</p></li></ol>",
  );
});

test("mixed paragraphs and list items form one compatible list and one history entry", () => {
  const source = '<p id="lead">one</p><ul id="list"><li><b>two</b></li></ul><p>three</p>';
  const owner = new RichEditingSession(source, options);
  select(owner, owner.snapshot().state.text.length, 0);
  const before = owner.snapshot().document;
  const result = owner.input({ type: "toggle-list", kind: "UL" });
  expect(result.document.current.html).toBe(
    '<ul id="list"><li><p id="lead">one</p></li><li><p><b>two</b></p></li><li><p>three</p></li></ul>',
  );
  expect(result.document.revision).toBe(before.revision + 1);
  expect(result.document.undo.map((entry) => entry.label)).toEqual(["Bulleted list"]);
  expect(result.state.selection.anchor).toBeGreaterThan(result.state.selection.focus);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("mixed conversion and paragraph grouping share one numbered-list undo", () => {
  const source = '<ul><li><p>a</p></li></ul><h2 id="heading">b</h2>';
  const owner = new RichEditingSession(source, options);
  select(owner, 0, owner.snapshot().state.text.length);
  const result = owner.input({ type: "create-list", kind: "OL" });
  expect(result.document.current.html).toBe(
    '<ol><li><p>a</p></li><li><h2 id="heading">b</h2></li></ol>',
  );
  expect(result.document.undo).toHaveLength(1);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("mixed list creation retains authored numbering and container boundaries", () => {
  const source = '<ol id="authored" start="5"><li><p>a</p></li></ol><p>b</p>';
  const owner = new RichEditingSession(source, options);
  select(owner, 0, owner.snapshot().state.text.length);
  expect(owner.input({ type: "create-list", kind: "OL" }).document.current.html).toBe(
    '<ol id="authored" start="5"><li><p>a</p></li></ol><ol><li><p>b</p></li></ol>',
  );
});

test("mixed list preparation preserves the owner if a later admission fails", () => {
  let armed = false,
    calls = 0;
  const failure = { reason: "grouping admission failed" };
  const owner = new RichEditingSession(
    '<ul><li><a href="https://example.test/">a</a></li></ul><p>b</p>',
    {
      policy: {
        ...options.policy,
        allowUrl: () => {
          // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
          // oxlint-disable-next-line typescript/only-throw-error
          if (armed && ++calls === 2) throw failure;
          return true;
        },
      },
    },
  );
  select(owner, 0, owner.snapshot().state.text.length);
  const before = owner.snapshot();
  armed = true;
  let caught: unknown;
  try {
    owner.input({ type: "create-list", kind: "OL" });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().sequence).toBe(before.sequence);
});
