import { expect, test } from "bun:test";
import { richDecorationFormatState } from "./decoration-state.ts";
import { RichEditingSession } from "./session.ts";
import { RichEditingWorker } from "./worker-client.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
const options = { policy: wordProcessorPolicy(() => false) };
function selected(source: string, anchor: number, focus: number) {
  const owner = new RichEditingSession(source, options);
  const value = owner.snapshot();
  owner.apply({
    session: value.session,
    baseRevision: value.state.revision,
    command: { type: "select", selection: { anchor, focus } },
  });
  return owner;
}

test("decoration state includes ancestor propagation despite a descendant none", () => {
  const owner = selected(
    '<p style="text-decoration:underline"><span style="text-decoration:none">abc</span></p>',
    2,
    1,
  );
  expect(richDecorationFormatState(owner.snapshot().document.current)).toEqual({
    underline: true,
    strikeThrough: false,
  });
  const changed = owner.input({ type: "format-decoration", mark: "underline" });
  expect(richDecorationFormatState(changed.document.current)).toEqual({
    underline: false,
    strikeThrough: false,
  });
  expect(changed.document.undo).toHaveLength(1);
  expect(changed.state.selection).toEqual({ anchor: 2, focus: 1 });
});

test("direction-independent mixed range toggles use the first selected text", () => {
  for (const [anchor, focus] of [
    [0, 4],
    [4, 0],
  ]) {
    const source = "<p><u>ab</u>cd</p>";
    const owner = selected(source, anchor, focus);
    const changed = owner.input({ type: "format-decoration", mark: "underline" });
    expect(changed.document.current.html).toBe("<p>abcd</p>");
    expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
  }
});

test("unresolved decoration toggles reject without changing pending or document state", () => {
  const owner = selected('<span style="text-decoration:var(--line)">abc</span>', 1, 1);
  const before = owner.snapshot();
  expect(richDecorationFormatState(before.document.current).underline).toBeNull();
  expect(() => owner.input({ type: "format-decoration", mark: "underline" })).toThrow(
    "requires resolved style context",
  );
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().typingFont).toBe(before.typingFont);
});

test("worker confirms caret toggle state through composition and undo", async () => {
  const worker = new RichEditingWorker(() => false);
  try {
    const initial = await worker.open("");
    expect(initial.decorationFormat).toEqual({ underline: false, strikeThrough: false });
    expect(
      (await worker.input({ type: "format-decoration", mark: "underline" })).decorationFormat
        .underline,
    ).toBe(true);
    const preview = await worker.input({ type: "preedit", text: "字", start: 1, length: 0 });
    expect(preview.decorationFormat.underline).toBe(true);
    expect(preview.current.source).toBe("");
    expect((await worker.input({ type: "commit-composition" })).current.html).toBe("<u>字</u>");
    expect((await worker.input({ type: "undo" })).decorationFormat.underline).toBe(false);
  } finally {
    await worker.dispose();
  }
});
