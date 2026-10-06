import { expect, test } from "bun:test";
import { RichEditingSession, type RichEditingCommand } from "./session.ts";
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

test("paragraph formatting does not silently omit unnormalized text or retag list containers", () => {
  const owner = new RichEditingSession("root<p>paragraph</p>", options);
  apply(owner, { type: "select", selection: { anchor: 0, focus: 10 } });
  const before = owner.snapshot();
  expect(() => owner.input({ type: "format-block", tag: "H1" })).toThrow("paragraph normalization");
  expect(owner.snapshot().document).toBe(before.document);
  const list = new RichEditingSession("<ul><li>item</li></ul>", options);
  expect(() => list.input({ type: "format-block", tag: "H2" })).toThrow("paragraph normalization");
  expect(list.snapshot().document.current.html).toBe("<ul><li>item</li></ul>");
});
