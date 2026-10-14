import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { CodeEditor } from "./code-editor.ts";
import { Box } from "./box.ts";
import type { CodeEditorBounds } from "../../../platform/renderer/code-editor-contract.ts";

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

test("CodeEditor does not wrap unless asked", () => {
  expect(new CodeEditor().snapshot()).toMatchObject({
    state: { content: { codeEditor: { wrap: false } } },
  });
  expect(new CodeEditor().lineWrap().snapshot()).toMatchObject({
    state: { content: { codeEditor: { wrap: true } } },
  });
  expect(new CodeEditor().lineWrap().lineWrap(false).snapshot()).toMatchObject({
    state: { content: { codeEditor: { wrap: false } } },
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

test("CodeEditor completions and diagnostics are closed retained values", () => {
  const empty = new CodeEditor().snapshot();
  expect(empty).toMatchObject({
    state: { content: { codeEditor: { completions: null, diagnostics: [] } } },
  });

  const editor = new CodeEditor()
    .completions({
      symbols: [
        {
          name: "App",
          kind: "class",
          detail: "Cross-app automation",
          members: [{ name: "launch", kind: "method", detail: "launch(id)" }],
        },
      ],
    })
    .diagnostics([{ line: 3, message: "Expect expression.", severity: "error" }]);

  expect(editor.snapshot()).toMatchObject({
    state: {
      content: {
        codeEditor: {
          completions: {
            symbols: [
              {
                name: "App",
                kind: "class",
                detail: "Cross-app automation",
                members: [{ name: "launch", kind: "method", detail: "launch(id)" }],
              },
            ],
          },
          diagnostics: [{ line: 3, message: "Expect expression.", severity: "error" }],
        },
      },
    },
  });
});

test("CodeEditor diagnostics clear back to an empty list", () => {
  const editor = new CodeEditor().diagnostics([{ line: 1, message: "boom", severity: "error" }]);
  expect(editor.diagnostics([]).snapshot()).toMatchObject({
    state: { content: { codeEditor: { diagnostics: [] } } },
  });
});

test("CodeEditor completions survive a mount as retained state, not a command", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor().completions({ symbols: [] }).diagnostics([]);
  editor.mount(renderer, "scribe");

  // Neither setter is a renderer command — they ride the content patch, so a
  // scope set before the lazy CodeMirror mount is still there afterwards.
  expect(renderer.commands).toEqual([]);
});

test("CodeEditor separators are closed retained line numbers", () => {
  expect(new CodeEditor().snapshot()).toMatchObject({
    state: { content: { codeEditor: { separators: [] } } },
  });
  expect(new CodeEditor().separators([4, 9]).snapshot()).toMatchObject({
    state: { content: { codeEditor: { separators: [4, 9] } } },
  });
});

test("CodeEditor setSelection routes a closed caret command", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor();
  editor.mount(renderer, "wrench");
  editor.setSelection({ line: 12, col: 5 });
  expect(renderer.commands).toEqual([
    { type: "code-editor", id: editor.id, action: { type: "set-selection", line: 12, col: 5 } },
  ]);
});

test("CodeEditor has no breakpoint gutter or execution line by default", () => {
  expect(new CodeEditor().snapshot()).toMatchObject({
    state: { content: { codeEditor: { breakpoints: null, executionLine: null } } },
  });
});

test("CodeEditor breakpoints and execution line are closed retained values", () => {
  const editor = new CodeEditor().breakpoints([3, 7]).executionLine(3);
  expect(editor.snapshot()).toMatchObject({
    state: { content: { codeEditor: { breakpoints: [3, 7], executionLine: 3 } } },
  });
  expect(editor.breakpoints(null).executionLine(null).snapshot()).toMatchObject({
    state: { content: { codeEditor: { breakpoints: null, executionLine: null } } },
  });
});

test("CodeEditor reports gutter clicks without changing its breakpoints", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor().breakpoints([2]);
  const toggled: number[] = [];
  editor.onToggleBreakpoint((line) => toggled.push(line));
  editor.mount(renderer, "scribe");

  renderer.emit({ type: "code-editor-breakpoint", id: editor.id, line: 5 });

  expect(toggled).toEqual([5]);
  expect(editor.snapshot()).toMatchObject({
    state: { content: { codeEditor: { breakpoints: [2] } } },
  });
});

test("CodeEditor test marks are a closed retained value; a click reports the line and bounds", () => {
  expect(new CodeEditor().snapshot()).toMatchObject({
    state: { content: { codeEditor: { testMarks: null } } },
  });
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor().testMarks([{ line: 3, status: "fail" }]);
  expect(editor.snapshot()).toMatchObject({
    state: { content: { codeEditor: { testMarks: [{ line: 3, status: "fail" }] } } },
  });
  const seen: [number, CodeEditorBounds][] = [];
  editor.onTestMarkClick((line, bounds) => void seen.push([line, bounds]));
  editor.mount(renderer, "wrench");
  const bounds = { left: 0, top: 0, right: 16, bottom: 20 };
  renderer.emit({ type: "code-editor-test-mark", id: editor.id, line: 3, bounds });
  expect(seen).toEqual([[3, bounds]]);
  expect(editor.testMarks(null).snapshot()).toMatchObject({
    state: { content: { codeEditor: { testMarks: null } } },
  });
});

test("CodeEditor routes bookmark commands and reads the count", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor();
  editor.mount(renderer, "wrench");
  editor.toggleBookmark().nextBookmark().previousBookmark().clearBookmarks();
  expect(renderer.commands.map((c) => (c.type === "code-editor" ? c.action.type : c.type))).toEqual(
    ["toggle-bookmark", "next-bookmark", "previous-bookmark", "clear-bookmarks"],
  );
  renderer.commandResults.push({ type: "code-editor", result: { type: "number", value: 2 } });
  expect(editor.bookmarkCount()).toBe(2);
  expect(new CodeEditor().bookmarkCount()).toBe(0);
});

test("completion rows may carry documentation", () => {
  const editor = new CodeEditor().completions({
    symbols: [
      {
        name: "Keys",
        kind: "class",
        info: "Key numbers.",
        members: [{ name: "enter", kind: "property", detail: "= 13", info: "Enter" }],
      },
    ],
  });
  expect(editor.snapshot()).toMatchObject({
    state: {
      content: {
        codeEditor: {
          completions: { symbols: [{ info: "Key numbers.", members: [{ info: "Enter" }] }] },
        },
      },
    },
  });
});

test("CodeEditor has no fold gutter by default; fold ranges are closed values", () => {
  expect(new CodeEditor().snapshot()).toMatchObject({
    state: { content: { codeEditor: { foldRanges: null } } },
  });
  const editor = new CodeEditor().foldRanges([{ from: 2, to: 6 }]);
  expect(editor.snapshot()).toMatchObject({
    state: { content: { codeEditor: { foldRanges: [{ from: 2, to: 6 }] } } },
  });
});

test("CodeEditor routes fold-all and unfold-all", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor();
  editor.mount(renderer, "wrench");
  editor.foldAll().unfoldAll();
  expect(renderer.commands.map((c) => (c.type === "code-editor" ? c.action.type : c.type))).toEqual(
    ["fold-all", "unfold-all"],
  );
});

test("a data tip may carry a detail and a link; the link reports its place", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor().dataTip({
    line: 3,
    col: 5,
    text: "text",
    detail: "The text in the box.",
    link: "Open in Help",
  });
  const clicked: { line: number; col: number }[] = [];
  editor.onDataTipLink((at) => clicked.push(at));
  editor.mount(renderer, "wrench");
  renderer.emit({ type: "code-editor-data-tip-link", id: editor.id, line: 3, col: 5 });
  expect(clicked).toEqual([{ line: 3, col: 5 }]);
  expect(editor.snapshot()).toMatchObject({
    state: { content: { codeEditor: { dataTip: { link: "Open in Help" } } } },
  });
});

test("renderer observations survive remount without being echoed as document replacements", () => {
  const renderer = new RecordingRenderer();
  const editor = new CodeEditor().doc("original").breakpoints([1]);
  const first = new Box().child(editor).mount(renderer, "first");
  first.flush();
  renderer.batches.length = 0;
  renderer.emit({
    type: "code-editor-change",
    id: editor.id,
    document: "edited\ntext",
    userEdit: true,
  });
  renderer.emit({ type: "code-editor-breakpoints-moved", id: editor.id, lines: [2] });
  expect(editor.snapshot().state.content.codeEditor).toMatchObject({
    document: "edited\ntext",
    breakpoints: [2],
  });
  first.flush();
  expect(renderer.commands).toEqual([]);
  expect(renderer.batches).toEqual([]);
  const destination = new Box();
  const second = destination.mount(new RecordingRenderer(), "second");
  destination.child(editor);
  first.flush();
  second.flush();
  renderer.emit({ type: "code-editor-change", id: editor.id, document: "late", userEdit: true });
  renderer.emit({ type: "code-editor-breakpoints-moved", id: editor.id, lines: [99] });
  expect(editor.snapshot().state.content.codeEditor).toMatchObject({
    document: "edited\ntext",
    breakpoints: [2],
  });
  second.dispose();
  first.dispose();
});
