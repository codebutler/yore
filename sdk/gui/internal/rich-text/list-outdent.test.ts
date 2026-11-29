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

test("mixed-depth outdent publishes one revision and one undo entry", () => {
  const source =
    '<ul id="outer"><li>a<ul><li id="nested">b</li></ul></li><li id="top">c</li><li>d</li></ul>';
  const owner = new RichEditingSession(source, options);
  const text = owner.snapshot().state.text;
  select(owner, text.indexOf("c") + 1, text.indexOf("b"));
  const before = owner.snapshot().document;
  const result = owner.input({ type: "outdent-list" });
  expect(result.document.current.html).toBe(
    '<ul id="outer"><li>a</li><li id="nested">b</li></ul><div><div id="top">c</div></div><ul><li>d</li></ul>',
  );
  expect(result.document.revision).toBe(before.revision + 1);
  expect(result.document.undo.map((entry) => entry.label)).toEqual(["Outdent list"]);
  expect(result.state.selection.anchor).toBeGreaterThan(result.state.selection.focus);
  expect(result.state.text.slice(result.state.selection.focus, result.state.selection.anchor)).toBe(
    "b\nc",
  );
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("mixed outdent preserves original outer ordinals across its private preparation", () => {
  const owner = new RichEditingSession(
    '<ol start="5"><li>a<ul><li>b</li></ul></li><li>c</li><li>d</li></ol>',
    options,
  );
  const text = owner.snapshot().state.text;
  select(owner, text.indexOf("b"), text.indexOf("c") + 1);
  expect(owner.input({ type: "outdent-list" }).document.current.html).toBe(
    '<ol start="5"><li>a</li><li>b</li></ol><div><div>c</div></div><ol start="7"><li>d</li></ol>',
  );
});

test("a later mixed-outdent admission failure preserves exact failure and original owner", () => {
  let armed = false,
    calls = 0;
  const failure = { reason: "later admission failed" };
  const owner = new RichEditingSession(
    '<ul><li>a<ul><li><a href="https://example.test/">b</a></li></ul></li><li>c</li></ul>',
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
  const text = owner.snapshot().state.text;
  select(owner, text.indexOf("b"), text.indexOf("c") + 1);
  const before = owner.snapshot();
  armed = true;
  let caught: unknown;
  try {
    owner.input({ type: "outdent-list" });
  } catch (error) {
    caught = error;
  }
  expect(calls).toBe(2);
  expect(caught).toBe(failure);
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().sequence).toBe(before.sequence);
});
