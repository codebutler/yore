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

test("indent moves consecutive items together and preserves formatting, direction and undo", () => {
  const source =
    '<ul id="list"><li id="a">one</li><li id="b"><b>two</b></li><li id="c">three</li><li>four</li></ul>';
  const owner = new RichEditingSession(source, options);
  const text = owner.snapshot().state.text;
  select(owner, text.indexOf("three") + 5, text.indexOf("two"));
  const result = owner.input({ type: "indent-list" });
  expect(result.document.current.html).toBe(
    '<ul id="list"><li id="a">one<ul><li id="b"><b>two</b></li><li id="c">three</li></ul></li><li>four</li></ul>',
  );
  const { anchor, focus } = result.state.selection;
  expect(anchor).toBeGreaterThan(focus);
  expect(result.state.text.slice(focus, anchor)).toBe("two\nthree");
  expect(result.document.undo.map((entry) => entry.label)).toEqual(["Indent list"]);
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("indent reuses an existing trailing list and keeps exact empty-item caret", () => {
  const owner = new RichEditingSession(
    '<ol><li>a<ol id="nested" start="4"><li>b</li></ol></li><li id="empty"><p><br></p></li></ol>',
    options,
  );
  const before = owner.snapshot();
  const point = { path: [0, 1, 0], offset: 0 };
  owner.apply({
    session: before.session,
    baseRevision: before.state.revision,
    command: { type: "select-tree", selection: { anchor: point, focus: point } },
  });
  expect(owner.input({ type: "indent-list" }).document.current.html).toBe(
    '<ol><li>a<ol id="nested" start="4"><li>b</li><li id="empty"><p><br></p></li></ol></li></ol>',
  );
  expect(owner.input({ type: "insert-text", text: "item" }).document.current.html).toBe(
    '<ol><li>a<ol id="nested" start="4"><li>b</li><li id="empty"><p>item<br></p></li></ol></li></ol>',
  );
});

test("first-item indentation is a no-op and retains source and redo", () => {
  const owner = new RichEditingSession("<UL><li>first</li><li>second</li></UL>", options);
  owner.input({ type: "insert-text", text: "x" });
  owner.input({ type: "undo" });
  const before = owner.snapshot().document;
  expect(owner.input({ type: "indent-list" }).document).toBe(before);
  expect(before.redo).toHaveLength(1);
});

test("an already selected ancestor carries nested items without double indentation", () => {
  const owner = new RichEditingSession(
    "<ul><li>a</li><li>b<ul><li>c</li><li>d</li></ul></li></ul>",
    options,
  );
  const text = owner.snapshot().state.text;
  select(owner, text.indexOf("b"), text.indexOf("d") + 1);
  expect(owner.input({ type: "indent-list" }).document.current.html).toBe(
    "<ul><li>a<ul><li>b<ul><li>c</li><li>d</li></ul></li></ul></li></ul>",
  );
});
