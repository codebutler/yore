import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { CodeEditor } from "./widgets/code-editor.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";
import { editorCompletion } from "./editor-completion.ts";

const scope = {
  symbols: [
    {
      name: "Console",
      kind: "object" as const,
      members: [{ name: "print", kind: "method" as const, info: "Prints a value." }],
    },
    {
      name: "Color",
      kind: "class" as const,
      members: [],
      additionalEdits: [{ line: 1, col: 1, endLine: 1, endCol: 1, text: 'import "color"\n' }],
    },
  ],
};
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

test("additional edits follow their original target through inserted lines and undo atomically", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(
      new CodeEditor().completions({
        symbols: [
          {
            name: "Color",
            kind: "class",
            members: [],
            additionalEdits: [{ line: 2, col: 1, endLine: 2, endCol: 4, text: "imported" }],
          },
        ],
      }),
    ).state.content.codeEditor,
    'additional edits follow their original target through inserted lines and undo atomically requires widgetKernel(new CodeEditor().completions({ symbols: [ { name: "Color", kind: "class", members: [], ',
  );
  const session = new TextEditingSession("header\r\nold\r\n");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "read" });
  apply({ type: "text", text: "prefix\r\n" });
  const before = apply({ type: "read" }).document;
  apply({ type: "select", anchor: before.length, focus: before.length });
  apply({ type: "text", text: "Col" });
  expect(apply({ type: "completion", action: "accept" }).document).toBe(
    "prefix\r\nheader\r\nimported\r\nColor",
  );
  const undone = apply({ type: "command", action: { type: "undo" } });
  expect(undone.document).toBe(before + "Col");
  expect(undone.state.selection).toEqual({ anchor: before.length + 3, focus: before.length + 3 });
  session.dispose();
});

test("changed additional-edit targets are withheld until a fresh scope arrives", () => {
  const completions = {
    symbols: [
      {
        name: "Color",
        kind: "class" as const,
        members: [],
        additionalEdits: [{ line: 1, col: 1, endLine: 1, endCol: 4, text: "imported" }],
      },
    ],
  };
  let codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().completions(completions)).state.content.codeEditor,
    "changed additional-edit targets are withheld until a fresh scope arrives requires widgetKernel(new CodeEditor().completions(completions)).state.content.codeEditor",
  );
  const session = new TextEditingSession("old\n");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "select", anchor: 0, focus: 3 });
  apply({ type: "text", text: "new" });
  apply({ type: "select", anchor: 4, focus: 4 });
  expect(apply({ type: "text", text: "Col" }).completion).toBeNull();
  expect(apply({ type: "completion", action: "accept" }).document).toBe("new\nCol");
  codeState = { ...codeState, completions: { ...completions } };
  expect(
    apply({ type: "key", key: " ", modifiers: { ...modifiers, ctrl: true } }).completion,
  ).not.toBeNull();
  expect(apply({ type: "completion", action: "accept" }).document).toBe("imported\nColor");
  session.dispose();
});

test("additional edits overlapping the completed word are rejected before any mutation", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(
      new CodeEditor().completions({
        symbols: [
          {
            name: "Color",
            kind: "class",
            members: [],
            additionalEdits: [{ line: 1, col: 2, endLine: 1, endCol: 3, text: "bad" }],
          },
        ],
      }),
    ).state.content.codeEditor,
    'additional edits overlapping the completed word are rejected before any mutation requires widgetKernel(new CodeEditor().completions({ symbols: [ { name: "Color", kind: "class", members: [], ',
  );
  const session = new TextEditingSession("Col");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "select", anchor: 3, focus: 3 });
  expect(
    apply({ type: "key", key: " ", modifiers: { ...modifiers, ctrl: true } }).completion,
  ).toBeNull();
  expect(apply({ type: "completion", action: "accept" }).document).toBe("Col");
  session.dispose();
});

test("additional edits outside the source document are rejected instead of clamped", () => {
  for (const edit of [
    { line: 3, col: 1, endLine: 3, endCol: 1, text: "bad" },
    { line: 1, col: 5, endLine: 1, endCol: 5, text: "bad" },
    { line: 1, col: 1, endLine: 1, endCol: 5, text: "bad" },
    { line: 0, col: 1, endLine: 1, endCol: 1, text: "bad" },
  ]) {
    const codeState = requiredFixtureValue(
      widgetKernel(
        new CodeEditor().completions({
          symbols: [{ name: "Color", kind: "class", members: [], additionalEdits: [edit] }],
        }),
      ).state.content.codeEditor,
      'additional edits outside the source document are rejected instead of clamped requires widgetKernel(new CodeEditor().completions({ symbols: [{ name: "Color", kind: "class", members: [], a',
    );
    const session = new TextEditingSession("old\r\nCol");
    const apply = (input: EditingInput) =>
      session.apply({ input }, false, { code: true, codeState });
    apply({ type: "select", anchor: 8, focus: 8 });
    expect(
      apply({ type: "key", key: " ", modifiers: { ...modifiers, ctrl: true } }).completion,
    ).toBeNull();
    expect(apply({ type: "completion", action: "accept" }).document).toBe("old\r\nCol");
    session.dispose();
  }
});

test("completion resolves members and suppresses strings and line comments", () => {
  expect(editorCompletion("Console.", 8, scope, false)?.options.map((o) => o.name)).toEqual([
    "print",
  ]);
  expect(editorCompletion('"Console.', 9, scope, false)).toBeNull();
  expect(editorCompletion("// Console.", 11, scope, false)).toBeNull();
  expect(editorCompletion("", 0, scope, false)).toBeNull();
  expect(editorCompletion("", 0, scope, true)?.options).toHaveLength(2);
});

test("completion accepts abbreviated identifiers while ranking prefixes first", () => {
  expect(editorCompletion("Cn", 2, scope, false)?.options.map((option) => option.name)).toEqual([
    "Console",
  ]);
  expect(editorCompletion("Col", 3, scope, false)?.options.map((option) => option.name)).toEqual([
    "Color",
    "Console",
  ]);
  expect(editorCompletion("Cz", 2, scope, true)).toBeNull();
  const members = {
    symbols: [
      {
        name: "view",
        kind: "object" as const,
        members: [{ name: "getBackgroundColor", kind: "method" as const }],
      },
    ],
  };
  expect(editorCompletion("view.gBC", 8, members, false)?.options[0].name).toBe(
    "getBackgroundColor",
  );
});

test("completion acceptance and additional import form one undo step before command-line submit", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().commandLine().completions(scope)).state.content.codeEditor,
    "completion acceptance and additional import form one undo step before command-line submit requires widgetKernel(new CodeEditor().commandLine().completions(scope)).state.content.codeEditor",
  );
  const session = new TextEditingSession("");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  const typed = apply({ type: "text", text: "Col" });
  expect(typed.completionChanged).toBe(true);
  expect(typed.completion?.options.map((o) => o.name)).toEqual(["Color", "Console"]);
  const accepted = apply({ type: "key", key: "Enter", modifiers });
  expect(accepted.intent).toBeNull();
  expect(accepted.document).toBe('import "color"\nColor');
  expect(accepted.state.selection.focus).toBe(accepted.document.length);
  expect(accepted.completion).toBeNull();
  expect(accepted.completionChanged).toBe(true);
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("Col");
  expect(apply({ type: "command", action: { type: "redo" } }).document).toBe(accepted.document);
  expect(apply({ type: "key", key: "Enter", modifiers }).intent?.type).toBe("submit");
  session.dispose();
});

test("explicit completion navigation and escape do not mutate text", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().completions(scope)).state.content.codeEditor,
    "explicit completion navigation and escape do not mutate text requires widgetKernel(new CodeEditor().completions(scope)).state.content.codeEditor",
  );
  const session = new TextEditingSession("");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  expect(
    apply({ type: "key", key: " ", modifiers: { ...modifiers, ctrl: true } }).completion?.options,
  ).toHaveLength(2);
  expect(apply({ type: "key", key: "ArrowDown", modifiers }).completion?.selected).toBe(1);
  expect(apply({ type: "key", key: "Escape", modifiers }).completion).toBeNull();
  expect(apply({ type: "read" }).document).toBe("");
  session.dispose();
});

test("completion follows fresh service scope and closes when the caret leaves its replacement span", () => {
  let codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().completions(scope)).state.content.codeEditor,
    "completion follows fresh service scope and closes when the caret leaves its replacement span requires widgetKernel(new CodeEditor().completions(scope)).state.content.codeEditor",
  );
  const session = new TextEditingSession("");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "text", text: "Con" });
  codeState = {
    ...codeState,
    completions: { symbols: [{ name: "Connection", kind: "class", members: [] }] },
  };
  expect(apply({ type: "read" }).completion?.options.map((option) => option.name)).toEqual([
    "Connection",
  ]);
  expect(apply({ type: "key", key: "Enter", modifiers }).document).toBe("Connection");
  apply({ type: "command", action: { type: "undo" } });
  apply({ type: "key", key: " ", modifiers: { ...modifiers, ctrl: true } });
  expect(apply({ type: "key", key: "ArrowLeft", modifiers }).completion).toBeNull();
  session.dispose();
});

test("stale completion snapshots cannot apply positional edits against a newer document", () => {
  const document = "// new heading\r\nCol";
  let codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().completions({ ...scope, sourceDocument: "Col" })).state.content
      .codeEditor,
    'stale completion snapshots cannot apply positional edits against a newer document requires widgetKernel(new CodeEditor().completions({ ...scope, sourceDocument: "Col" })).state.content .codeE',
  );
  const session = new TextEditingSession(document);
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "select", anchor: document.length, focus: document.length });
  const open = () => apply({ type: "key", key: " ", modifiers: { ...modifiers, ctrl: true } });
  expect(open().completion?.options.map((option) => option.name)).toEqual(["Console"]);
  expect(apply({ type: "key", key: "Enter", modifiers }).document).toBe(
    "// new heading\r\nConsole",
  );
  apply({ type: "command", action: { type: "undo" } });
  codeState = { ...codeState, completions: { ...scope, sourceDocument: document } };
  expect(open().completion?.options[0].name).toBe("Color");
  // Admission happens once: ordinary later typing still maps the accepted
  // snapshot's auxiliary edits instead of making the scope instantly stale.
  apply({ type: "text", text: "o" });
  expect(apply({ type: "key", key: "Enter", modifiers }).document).toBe(
    'import "color"\n// new heading\r\nColor',
  );
  session.dispose();
});

test("explicit empty-prefix completion starts at the caret and typed completion covers its word", () => {
  expect(editorCompletion("    ", 4, scope, true)?.from).toBe(4);
  expect(editorCompletion("    ", 4, scope, false)).toBeNull();
  expect(editorCompletion("  Cons", 6, scope, false)?.from).toBe(2);
  expect(editorCompletion("  Cons", 6, scope, true)?.from).toBe(2);
});

test("context values complete inside strings and acceptance uses the supplied text atomically", () => {
  const context = {
    line: 1,
    col: 8,
    inString: true,
    exclusive: true,
    options: [{ label: "left", apply: "left", kind: "value" as const }],
  };
  expect(editorCompletion('align("le', 9, null, false, context)?.from).toBe(7);
  expect(editorCompletion('align("le\n', 10, null, false, context)).toBeNull();
  const codeState = requiredFixtureValue(
    widgetKernel(
      new CodeEditor().contextCompletions({
        ...context,
        inString: false,
        col: 1,
        options: [{ label: "title", apply: '"title": ', kind: "key" }],
      }),
    ).state.content.codeEditor,
    "context values complete inside strings and acceptance uses the supplied text atomically requires widgetKernel(new CodeEditor().contextCompletions({ ...context, inString: false, col: 1, options: [{ ",
  );
  const session = new TextEditingSession("");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "text", text: "ti" });
  expect(apply({ type: "completion", action: "accept" }).document).toBe('"title": ');
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("ti");
  session.dispose();
});

test("fluent setter calls resolve the returned completion type", () => {
  const scope = {
    symbols: [
      {
        name: "b",
        kind: "object" as const,
        members: [{ name: "text", kind: "property" as const, type: "String", callType: "Button" }],
      },
    ],
    types: [{ name: "Button", members: [{ name: "enabled", kind: "property" as const }] }],
  };
  const source = 'b.text("OK").';
  expect(editorCompletion(source, source.length, scope, false)?.options.map((o) => o.name)).toEqual(
    ["enabled"],
  );
});

test("an exclusive context at a different place does not suppress ordinary scope completion", () => {
  const context = {
    line: 2,
    col: 1,
    inString: true,
    exclusive: true,
    options: [{ label: "left", kind: "value" as const }],
  };
  expect(
    editorCompletion("Con", 3, scope, false, context)?.options.map((option) => option.name),
  ).toEqual(["Console"]);
});
