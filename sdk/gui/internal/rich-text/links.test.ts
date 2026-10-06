import { expect, test } from "bun:test";
import { RichEditingSession, type RichEditingCommand } from "./session.ts";
import { richLinkAt } from "./links.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const options = { policy: wordProcessorPolicy(() => false) };
const apply = (owner: RichEditingSession, command: RichEditingCommand) => {
  const before = owner.snapshot();
  return owner.apply({ session: before.session, baseRevision: before.state.revision, command });
};

test("insert link escapes text and URL, keeps an internal caret and undoes exact source", () => {
  const source = "<P>before after</P>";
  const owner = new RichEditingSession(source, options);
  const result = apply(owner, {
    type: "set-link",
    range: { from: 7, to: 7 },
    href: 'https://example.test/?a=1&b="two"',
    text: "<link>",
  });
  expect(result.document.current.html).toBe(
    '<p>before <a href="https://example.test/?a=1&amp;b=&quot;two&quot;" target="_blank" rel="noopener noreferrer">&lt;link&gt;</a>after</p>',
  );
  expect(richLinkAt(result.document.current, result.state.selection.focus)?.text).toBe("<link>");
  expect(owner.input({ type: "insert-text", text: "!" }).document.current.html).toContain(
    "&lt;link&gt;!</a>",
  );
  owner.input({ type: "undo" });
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("retargeting preserves formatting and unlink preserves non-link attributes", () => {
  const owner = new RichEditingSession(
    '<p><a id="link" class="kept" href="https://old.test"><b>abc</b></a>z</p>',
    options,
  );
  const changed = apply(owner, {
    type: "set-link",
    range: { from: 0, to: 3 },
    href: "https://new.test",
  });
  expect(changed.document.current.html).toBe(
    '<p><a id="link" class="kept" href="https://new.test" target="_blank" rel="noopener noreferrer"><b>abc</b></a>z</p>',
  );
  const removed = apply(owner, { type: "set-link", range: { from: 0, to: 3 }, href: null });
  expect(removed.document.current.html).toBe(
    '<p><span id="link" class="kept"><b>abc</b></span>z</p>',
  );
});

test("unlink unwraps bare anchors while preserving directional structural selection", () => {
  const owner = new RichEditingSession(
    '<p>x<a href="https://old.test"><b>ab</b><i>cd</i></a>z</p>',
    options,
  );
  apply(owner, { type: "select", selection: { anchor: 5, focus: 1 } });
  const removed = apply(owner, { type: "set-link", range: { from: 1, to: 5 }, href: null });
  expect(removed.document.current.html).toBe("<p>x<b>ab</b><i>cd</i>z</p>");
  expect(removed.state.selection).toEqual({ anchor: 5, focus: 1 });
});

test("link lookup and retarget honor exact trailing-edge affinity", () => {
  const owner = new RichEditingSession('<p><a href="https://old.test">abc</a>after</p>', options);
  const point = { path: [0, 0, 0], offset: 3 };
  apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
  expect(richLinkAt(owner.snapshot().document.current, 3)?.href).toBe("https://old.test");
  expect(
    apply(owner, { type: "set-link", range: { from: 3, to: 3 }, href: "https://new.test" }).document
      .current.html,
  ).toBe(
    '<p><a href="https://new.test" target="_blank" rel="noopener noreferrer">abc</a>after</p>',
  );
});

test("explicit replacement text changes the complete existing link in one edit", () => {
  const owner = new RichEditingSession(
    '<p><a href="https://old.test"><b>abc</b></a>tail</p>',
    options,
  );
  const result = apply(owner, {
    type: "set-link",
    range: { from: 1, to: 2 },
    href: "https://new.test",
    text: "replacement",
  });
  expect(result.document.current.html).toBe(
    '<p><a href="https://new.test" target="_blank" rel="noopener noreferrer">replacement</a>tail</p>',
  );
  expect(result.state.selection).toEqual({ anchor: 11, focus: 11 });
  expect(result.document.undo).toHaveLength(1);
});

test("link commands reject forbidden URLs, stale revisions and read-only writes atomically", () => {
  const owner = new RichEditingSession("text", options),
    before = owner.snapshot();
  const command = {
    type: "set-link",
    range: { from: 0, to: 4 },
    href: "javascript:bad()",
  } as const;
  expect(() => apply(owner, command)).toThrow("URL is not allowed");
  expect(owner.snapshot().document).toBe(before.document);
  expect(() =>
    owner.apply({ session: before.session, baseRevision: before.state.revision, command }, true),
  ).toThrow("read only");
  owner.input({ type: "insert-text", text: "x" });
  expect(() =>
    owner.apply({ session: before.session, baseRevision: before.state.revision, command }),
  ).toThrow("stale");
});
