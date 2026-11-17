import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { EditorFolds } from "./editor-folds.ts";
import { TextEditingSession } from "./text-editing.ts";
import { CodeEditor } from "./widgets/code-editor.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";

const source = "class C {\n  method() {\n    value\n  }\n}";
const ranges = [
  { from: 1, to: 5 },
  { from: 2, to: 4 },
];

test("fold-all collapses innermost ranges and preserves their closing brackets", () => {
  const folds = new EditorFolds();
  folds.update(source, ranges);
  folds.all(true);
  expect(folds.hidden).toHaveLength(1);
  const inner = folds.hidden[0];
  expect(source.slice(inner.from, inner.to)).toBe("\n    value\n  ");
  expect(source[inner.to]).toBe("}");
  folds.toggle(folds.ranges[0].from);
  expect(folds.hidden).toHaveLength(1);
  expect(folds.hidden[0].from).toBe(source.indexOf("\n"));
  folds.all(false);
  expect(folds.hidden).toEqual([]);
});

test("folds follow typing and undo without changing document bytes and reveal selected text", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().foldRanges(ranges)).state.content.codeEditor,
    "folds follow typing and undo without changing document bytes and reveal selected text requires widgetKernel(new CodeEditor().foldRanges(ranges)).state.content.codeEditor",
  );
  const session = new TextEditingSession(source);
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  const collapsed = apply({ type: "command", action: { type: "fold-all" } });
  expect(collapsed.document).toBe(source);
  const original = collapsed.hiddenFolds[0];
  const typed = apply({ type: "text", text: "// note\n" });
  expect(typed.hiddenFolds[0].from).toBe(original.from + 8);
  expect(apply({ type: "command", action: { type: "undo" } }).hiddenFolds[0]).toEqual(original);
  expect(
    apply({ type: "select", anchor: original.from + 1, focus: original.to - 1 }).hiddenFolds,
  ).toEqual([]);
  expect(apply({ type: "read" }).document).toBe(source);
  session.dispose();
});

test("composition reveals its folded selection without committing bytes and disables fold toggles", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().foldRanges(ranges)).state.content.codeEditor,
    "composition reveals its folded selection without committing bytes and disables fold toggles requires widgetKernel(new CodeEditor().foldRanges(ranges)).state.content.codeEditor",
  );
  const session = new TextEditingSession(source);
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "select", anchor: 25, focus: 25 });
  const folded = apply({ type: "command", action: { type: "fold-all" } });
  expect(folded.hiddenFolds).toHaveLength(1);
  const composing = apply({ type: "preedit", text: "日本", start: 2, length: 0 });
  expect(composing.hiddenFolds).toEqual([]);
  expect(composing.document).toBe(source);
  expect(apply({ type: "fold", from: composing.folds[0].from }).handled).toBe(false);
  expect(apply({ type: "command", action: { type: "fold-all" } }).hiddenFolds).toEqual([]);
  expect(apply({ type: "cancel-composition" }).document).toBe(source);
  session.dispose();
});

test("a fold runs from the end of its first line to its last line", () => {
  const doc = "class A {\n  foo() {\n    x\n  }\n  bar() { 1 }\n  baz() {\n    y\n    z }\n}";
  const foldRangeAt = (_doc: string, ranges: { from: number; to: number }[], line: number) => {
    const folds = new EditorFolds();
    folds.update(
      doc,
      ranges.filter((r) => r.from === line),
    );
    return folds.ranges[0] ?? null;
  };
  // Member ending in a lone `}`: the bracket stays visible (`foo() {…}`).
  const foo = foldRangeAt(doc, [{ from: 2, to: 4 }], 2);
  expect(doc.slice(foo.from, foo.to)).toBe("\n    x\n  ");
  // A last line with code before its bracket folds whole.
  const baz = foldRangeAt(doc, [{ from: 6, to: 8 }], 6);
  expect(doc.slice(baz.from, baz.to)).toBe("\n    y\n    z }");
  // One-line regions fold nothing; lines that start no region fold nothing.
  expect(foldRangeAt(doc, [{ from: 5, to: 5 }], 5)).toBeNull();
  expect(foldRangeAt(doc, [{ from: 2, to: 4 }], 3)).toBeNull();
  // The longest region starting on a line wins; past-the-end clamps.
  const all = foldRangeAt(
    doc,
    [
      { from: 1, to: 4 },
      { from: 1, to: 99 },
    ],
    1,
  );
  expect(doc.slice(all.to, all.to + 1)).toBe("}");
  expect(all.to).toBe(doc.length - 1);
});
