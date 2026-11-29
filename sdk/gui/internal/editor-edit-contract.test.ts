import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { CodeEditor } from "./widgets/code-editor.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { CodeEditorTextEdit } from "../../platform/renderer/code-editor-contract.ts";

const insert = (line: number, col: number, text: string): CodeEditorTextEdit => ({
  line,
  col,
  endLine: line,
  endCol: col,
  text,
});

test("mounted and unmounted edits share line bounds, CRLF and insertion ordering", () => {
  for (const { source, edits, expected } of [
    { source: "a\r\nb", edits: [insert(1, 99, "!")], expected: "a!\r\nb" },
    { source: "abc", edits: [insert(1, 2, "X"), insert(1, 2, "Y")], expected: "aXYbc" },
    { source: "a\nb", edits: [insert(9, 99, "!")], expected: "a\nb!" },
  ]) {
    const unmounted = new CodeEditor().doc(source);
    const session = new TextEditingSession(source);
    try {
      const changed = session.apply(
        { input: { type: "command", action: { type: "apply-edits", edits, label: "Refactor" } } },
        false,
        { code: true },
      );
      expect(changed.document).toBe(expected);
      unmounted.applyEdits(edits, "Refactor");
      expect(unmounted.getValue()).toBe(expected);
      expect(widgetKernel(unmounted).snapshot().state.content.codeEditor?.document).toBe(expected);
      const restored = session.apply(
        { input: { type: "command", action: { type: "undo" } } },
        false,
        { code: true },
      );
      expect(restored.document).toBe(source);
    } finally {
      session.dispose();
    }
  }
});

test("invalid edit batches leave mounted and unmounted documents and history untouched", () => {
  const invalid: readonly CodeEditorTextEdit[][] = [
    [
      { line: 1, col: 1, endLine: 1, endCol: 3, text: "X" },
      { line: 1, col: 2, endLine: 1, endCol: 4, text: "Y" },
    ],
    [{ line: 1, col: 3, endLine: 1, endCol: 1, text: "X" }],
    [insert(1, NaN, "X")],
    [insert(1.5, 2, "X")],
  ];
  for (const edits of invalid) {
    const unmounted = new CodeEditor().doc("abc");
    const session = new TextEditingSession("abc");
    try {
      expect(() =>
        session.apply(
          { input: { type: "command", action: { type: "apply-edits", edits, label: "Invalid" } } },
          false,
          { code: true },
        ),
      ).toThrow();
      expect(session.apply({ input: { type: "read" } }).document).toBe("abc");
      expect(
        session.apply({ input: { type: "command", action: { type: "can-undo" } } }, false, {
          code: true,
        }).result,
      ).toEqual({ type: "boolean", value: false });
      expect(() => unmounted.applyEdits(edits)).toThrow();
      expect(unmounted.getValue()).toBe("abc");
    } finally {
      session.dispose();
    }
  }
});
