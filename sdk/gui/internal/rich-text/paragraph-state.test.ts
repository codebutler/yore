import { expect, test } from "bun:test";
import { richParagraphFormatState } from "./paragraph-state.ts";
import { RichEditingSession } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const options = { policy: wordProcessorPolicy(() => false) };

test("paragraph query resolves inherited alignment and logical direction", () => {
  for (const [source, tag, alignment] of [
    ['<div style="text-align:center"><h2>text</h2></div>', "H2", "center"],
    ['<p dir="rtl">text</p>', "P", "right"],
    ['<p dir="rtl" style="text-align:end">text</p>', "P", "left"],
    ['<p style="text-align:var(--unresolved)">text</p>', "P", null],
    ['<p dir="auto">text</p>', "P", null],
    ['<p style="all:initial!important;text-align:right">text</p>', "P", "left"],
  ] as const) {
    const owner = new RichEditingSession(source, options);
    expect(richParagraphFormatState(owner.snapshot().document.current)).toEqual({ tag, alignment });
  }
});

test("paragraph query shares root-boundary targeting with formatting commands", () => {
  const owner = new RichEditingSession('<p>one</p><h2 style="text-align:right">two</h2>', options);
  const initial = owner.snapshot();
  const point = { path: [], offset: 1 };
  owner.apply({
    session: initial.session,
    baseRevision: initial.state.revision,
    command: { type: "select-tree", selection: { anchor: point, focus: point } },
  });
  const before = owner.snapshot();
  expect(richParagraphFormatState(before.document.current)).toEqual({
    tag: "H2",
    alignment: "right",
  });
  expect(owner.snapshot().document).toBe(before.document);
});
