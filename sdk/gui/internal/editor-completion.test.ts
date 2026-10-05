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
  const codeState = new CodeEditor().commandLine().completions(scope).state.content.codeEditor!;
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
  const codeState = new CodeEditor().completions(scope).state.content.codeEditor!;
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
  let codeState = new CodeEditor().completions(scope).state.content.codeEditor!;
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
