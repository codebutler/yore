import { expect, test } from "bun:test";
import { RichEditingSession } from "./session.ts";
import { RichEditingWorker } from "./worker-client.ts";
import { richScriptFormatState } from "./script-state.ts";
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

test("switching script over a reversed range removes the opposite mark in one history entry", () => {
  const source = '<p><sub id="old">abcd</sub></p>';
  const owner = selected(source, 3, 1);
  expect(richScriptFormatState(owner.snapshot().document.current)).toEqual({
    subscript: true,
    superscript: false,
  });
  const result = owner.input({ type: "format-script", mark: "superscript" });
  expect(result.document.current.html).toContain("<sup>bc</sup>");
  expect(result.document.current.html.match(/id="old"/g)).toHaveLength(1);
  expect(richScriptFormatState(result.document.current)).toEqual({
    subscript: false,
    superscript: true,
  });
  expect(result.document.undo).toHaveLength(1);
  expect(result.state.selection).toEqual({ anchor: 3, focus: 1 });
  expect(owner.input({ type: "undo" }).document.current.source).toBe(source);
});

test("unknown author positioning cannot silently choose a script toggle", () => {
  const owner = selected('<span style="vertical-align:super">abc</span>', 0, 3);
  const before = owner.snapshot();
  expect(richScriptFormatState(before.document.current)).toEqual({
    subscript: null,
    superscript: null,
  });
  expect(() => owner.input({ type: "format-script", mark: "superscript" })).toThrow(
    "requires resolved style context",
  );
  expect(owner.snapshot().document).toBe(before.document);
});

test("worker caret toggles keep scripts exclusive and preserve cancel/commit history", async () => {
  const worker = new RichEditingWorker(() => false);
  try {
    await worker.open("");
    expect((await worker.input({ type: "format-script", mark: "subscript" })).scriptFormat).toEqual(
      { subscript: true, superscript: false },
    );
    expect(
      (await worker.input({ type: "format-script", mark: "superscript" })).scriptFormat,
    ).toEqual({ subscript: false, superscript: true });
    const preview = await worker.input({ type: "preedit", text: "仮", start: 1, length: 0 });
    expect(preview.undo).toHaveLength(0);
    expect((await worker.input({ type: "cancel-composition" })).current.source).toBe("");
    expect((await worker.input({ type: "insert-text", text: "x" })).current.html).toBe(
      "<sup>x</sup>",
    );
    const undone = await worker.input({ type: "undo" });
    expect(undone.scriptFormat).toEqual({ subscript: false, superscript: false });
    expect(undone.current.source).toBe("");
  } finally {
    await worker.dispose();
  }
});
