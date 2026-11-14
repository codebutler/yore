import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { CodeEditor } from "./widgets/code-editor.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

test("hover resolves expression identity and rejects data tips for a different anchor", () => {
  let codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().doc("Console.print(value)").dataTips(true)).state.content
      .codeEditor,
    'hover resolves expression identity and rejects data tips for a different anchor requires widgetKernel(new CodeEditor().doc("Console.print(value)").dataTips(true)).state .content.codeEditor',
  );
  const session = new TextEditingSession(codeState.document);
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  const hovered = apply({ type: "hover", offset: 10 });
  expect(hovered.hover).toEqual({ expression: "Console.print", line: 1, col: 1 });
  expect(hovered.hoverChanged).toBe(true);
  expect(apply({ type: "hover", offset: 11 }).hoverChanged).toBe(false);
  codeState = { ...codeState, dataTip: { line: 1, col: 15, text: "Wrong anchor" } };
  expect(apply({ type: "read" }).dataTip).toBeNull();
  codeState = {
    ...codeState,
    dataTip: { line: 1, col: 1, text: "Print a value", link: "Open in Help" },
  };
  expect(apply({ type: "read" }).dataTip?.text).toBe("Print a value");
  expect(apply({ type: "data-tip-link" }).intent).toEqual({
    type: "data-tip-link",
    line: 1,
    col: 1,
  });
  expect(apply({ type: "hover", offset: null }).hoverChanged).toBe(true);
  expect(apply({ type: "data-tip-link" }).handled).toBe(false);
  session.dispose();
});

test("typing and preedit retire expression hover without committing composition", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().doc("value").dataTips(true)).state.content.codeEditor,
    'typing and preedit retire expression hover without committing composition requires widgetKernel(new CodeEditor().doc("value").dataTips(true)).state.content.codeEditor',
  );
  const session = new TextEditingSession(codeState.document);
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "hover", offset: 2 });
  const composing = apply({ type: "preedit", text: "に", start: 1, length: 0 });
  expect(composing.hover).toBeNull();
  expect(composing.document).toBe("value");
  expect(apply({ type: "hover", offset: 2 }).hover).toBeNull();
  apply({ type: "cancel-composition" });
  apply({ type: "hover", offset: 2 });
  expect(apply({ type: "text", text: "x" }).hoverChanged).toBe(true);
  session.dispose();
});
