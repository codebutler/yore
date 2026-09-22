import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { CodeEditor } from "./code-editor.ts";

test("CodeEditor retains document-shaped configuration only", () => {
  const editor = new CodeEditor().doc("System.print(1)").language("wren").readOnly(true);

  expect(editor.snapshot()).toMatchObject({
    kind: "code-editor",
    state: {
      content: {
        codeEditor: {
          document: "System.print(1)",
          language: "wren",
          readOnly: true,
          collaboration: null,
        },
      },
    },
  });
});

test("CodeEditor routes closed editing commands through its renderer", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor();
  editor.mount(renderer, "scribe");

  editor.insertAtCursor("hello").appendLine("world").undo();
  expect(renderer.commands).toEqual([
    { type: "code-editor", id: editor.id, action: { type: "insert-at-cursor", text: "hello" } },
    { type: "code-editor", id: editor.id, action: { type: "append-line", text: "world" } },
    { type: "code-editor", id: editor.id, action: { type: "undo" } },
  ]);

  renderer.commandResults.push({
    type: "code-editor",
    result: { type: "boolean", value: true },
  });
  expect(editor.canUndo()).toBe(true);
});

test("CodeEditor converts renderer changes into ordinary and user-edit callbacks", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor();
  const changes: string[] = [];
  let userEdits = 0;
  editor.onChange((value) => changes.push(value)).onUserEdit(() => userEdits++);
  editor.mount(renderer, "text");

  renderer.emit({
    type: "code-editor-change",
    id: editor.id,
    document: "hello",
    userEdit: true,
  });

  expect(changes).toEqual(["hello"]);
  expect(userEdits).toBe(1);
});

test("CodeEditor line numbers are opt-in retained state", () => {
  expect(new CodeEditor().snapshot()).toMatchObject({
    state: { content: { codeEditor: { lineNumbers: false } } },
  });
  expect(new CodeEditor().lineNumbers().snapshot()).toMatchObject({
    state: { content: { codeEditor: { lineNumbers: true } } },
  });
});

test("CodeEditor routes find commands through its renderer", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor();
  editor.mount(renderer, "scribe");

  editor.openSearch().findNext().findPrevious();
  expect(renderer.commands).toEqual([
    { type: "code-editor", id: editor.id, action: { type: "open-search" } },
    { type: "code-editor", id: editor.id, action: { type: "find-next" } },
    { type: "code-editor", id: editor.id, action: { type: "find-previous" } },
  ]);
});
