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

test("outdent lifts an item and retains trailing numbered content after it", () => {
  const source =
    '<ul><li id="parent">a<ol id="nested" start="5"><li>b</li><li id="item"><b>c</b></li><li>d</li></ol><p>tail</p></li><li>e</li></ul>';
  const owner = new RichEditingSession(source, options);
  const at = owner.snapshot().state.text.indexOf("c");
  select(owner, at + 1, at);
  const result = owner.input({ type: "outdent-list" });
  expect(result.document.current.html).toBe(
    '<ul><li id="parent">a<ol id="nested" start="5"><li>b</li></ol></li><li id="item"><b>c</b><ol start="7"><li>d</li></ol><p>tail</p></li><li>e</li></ul>',
  );
  expect(result.state.selection.anchor).toBeGreaterThan(result.state.selection.focus);
  expect(result.state.text.slice(result.state.selection.focus, result.state.selection.anchor)).toBe(
    "c",
  );
  expect(result.document.undo.map((entry) => entry.label)).toEqual(["Outdent list"]);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("consecutive nested items outdent once while keeping their subtrees", () => {
  const owner = new RichEditingSession(
    "<ul><li>a<ul><li>b<ul><li>x</li></ul></li><li>c</li></ul></li></ul>",
    options,
  );
  const text = owner.snapshot().state.text;
  select(owner, text.indexOf("b"), text.indexOf("c") + 1);
  expect(owner.input({ type: "outdent-list" }).document.current.html).toBe(
    "<ul><li>a</li><li>b<ul><li>x</li></ul></li><li>c</li></ul>",
  );
});

test("top-level outdent removes one level, retaining selected descendant lists", () => {
  const owner = new RichEditingSession("<ul><li>a<ul><li>b</li></ul></li></ul>", options);
  select(owner, 0, owner.snapshot().state.text.length);
  expect(owner.input({ type: "outdent-list" }).document.current.html).toBe(
    "<div><div>a<ul><li>b</li></ul></div></div>",
  );
});

test("outdent retains an empty item's insertion caret", () => {
  const owner = new RichEditingSession(
    '<ul><li>a<ul><li id="item"><p><br></p></li></ul></li></ul>',
    options,
  );
  const before = owner.snapshot();
  const point = { path: [0, 0, 1, 0, 0], offset: 0 };
  owner.apply({
    session: before.session,
    baseRevision: before.state.revision,
    command: { type: "select-tree", selection: { anchor: point, focus: point } },
  });
  owner.input({ type: "outdent-list" });
  expect(owner.input({ type: "insert-text", text: "typed" }).document.current.html).toBe(
    '<ul><li>a</li><li id="item"><p>typed<br></p></li></ul>',
  );
});

test("unsupported mixed-depth outdent leaves document and history untouched", () => {
  const owner = new RichEditingSession("<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>", options);
  const text = owner.snapshot().state.text;
  select(owner, text.indexOf("b"), text.indexOf("c") + 1);
  const before = owner.snapshot().document;
  expect(() => owner.input({ type: "outdent-list" })).toThrow("mixed list depths");
  expect(owner.snapshot().document).toBe(before);
});
