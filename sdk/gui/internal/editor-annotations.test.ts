import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { CodeEditor } from "./widgets/code-editor.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

function fixture() {
  const editor = new CodeEditor()
    .doc("foo(9)")
    .inlayHints([{ line: 1, col: 5, label: "size:", kind: "parameter" }])
    .signatureHelp({
      line: 1,
      col: 4,
      active: 0,
      activeParameter: 0,
      signatures: [{ label: "foo(size)", parameters: [{ start: 4, end: 8 }] }],
    })
    .highlights([{ line: 1, col: 1, endCol: 4, kind: "read" }]);
  let code = requiredFixtureValue(
    widgetKernel(editor).state.content.codeEditor,
    "sdk/gui/internal/editor-annotations.test.ts requires widgetKernel(editor).state.content.codeEditor",
  );
  const session = new TextEditingSession(code.document);
  const apply = (input: EditingInput) => {
    const result = session.apply({ input }, false, { codeState: code });
    // Exactly the authored projection made by a mounted editor's onChange:
    // a new state object and document, with unchanged service-result arrays.
    code = { ...code, document: result.document };
    return result;
  };
  return { apply, session };
}

test("inlay hints, semantic marks and signature anchors follow typing and undo across authored echoes", () => {
  const { apply } = fixture();
  apply({ type: "read" });
  apply({ type: "text", text: "intro\n" });
  const shifted = apply({ type: "read" });
  expect(shifted.inlayHints[0].offset).toBe(10);
  expect(shifted.signatureHelp?.offset).toBe(9);
  expect(shifted.syntax).toMatchObject([{ start: 6, end: 9 }]);
  const undone = apply({ type: "command", action: { type: "undo" } });
  expect(undone.inlayHints[0].offset).toBe(4);
  expect(undone.signatureHelp?.offset).toBe(3);
  expect(undone.syntax).toMatchObject([{ start: 0, end: 3 }]);
});

test("IME presentation maps labels and anchors without transferring replaced semantic marks to preedit", () => {
  const { apply } = fixture();
  apply({ type: "select", anchor: 0, focus: 3 });
  const preedit = apply({ type: "preedit", text: "日本", start: 2, length: 0 });
  expect(preedit.document).toBe("foo(9)");
  expect(preedit.state.text).toBe("日本(9)");
  expect(preedit.syntax).toEqual([]);
  expect(preedit.inlayHints[0].offset).toBe(3);
  expect(preedit.signatureHelp?.offset).toBe(2);
  const cancelled = apply({ type: "cancel-composition" });
  expect(cancelled.inlayHints[0].offset).toBe(4);
  expect(cancelled.syntax).toMatchObject([{ start: 0, end: 3 }]);
});

test("writable inlay hints insert one undoable edit and reject stale or read-only requests", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(
      new CodeEditor().inlayHints([
        { line: 1, col: 6, label: " as Num", kind: "type", insert: " as Num" },
      ]),
    ).state.content.codeEditor,
    'writable inlay hints insert one undoable edit and reject stale or read-only requests requires widgetKernel(new CodeEditor().inlayHints([ { line: 1, col: 6, label: " as Num", kind: "type", insert',
  );
  const session = new TextEditingSession("var n = 1");
  const apply = (input: EditingInput, readOnly = false) =>
    session.apply({ input }, readOnly, { codeState });
  const view = apply({ type: "read" });
  const input: EditingInput = {
    type: "accept-inlay",
    document: view.document,
    hint: requiredFixtureValue(view.inlayHints[0], "editor inlay hint"),
  };
  expect(apply(input, true).document).toBe("var n = 1");
  expect(apply(input).document).toBe("var n as Num = 1");
  expect(apply(input).handled).toBe(false);
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("var n = 1");
  expect(apply({ ...input, hint: { ...input.hint, insert: " malicious" } }).handled).toBe(false);
  session.dispose();
});
