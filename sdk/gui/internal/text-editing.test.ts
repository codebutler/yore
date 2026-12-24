import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, spyOn, test } from "bun:test";
import type { CodeEditorAction } from "../../platform/renderer/code-editor-contract.ts";
import { TextEditingSession } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";
import { createReplacementRequestId } from "./editing-session-contract.ts";
import { CodeEditor } from "./widgets/code-editor.ts";
import { LONG_LINE_LIMIT_UNITS } from "../../std/long-lines.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

test("affinity-only selection changes publish a new revision and retain selection history", () => {
  const session = new TextEditingSession("abc אבג xyz");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  try {
    const before = { anchor: 4, focus: 4, bidi: { level: 0, association: -1 as const } };
    const after = { anchor: 4, focus: 4, bidi: { level: 1, association: 1 as const } };
    const first = apply({ type: "select-ranges", ranges: [before], primary: 0 });
    const second = apply({ type: "select-ranges", ranges: [after], primary: 0 });
    expect(second.state.selection).toEqual(after);
    expect(second.state.revision).toBe(first.state.revision + 1);
    expect(second.selectionChanged).toBe(true);
    expect(second.changed).toBe(false);
    const undo = apply({
      type: "key",
      key: "u",
      modifiers: { ...modifiers, meta: true },
      platform: "mac",
    });
    expect(undo.state.selection).toEqual(before);
    expect(undo.document).toBe("abc אבג xyz");
  } finally {
    session.dispose();
  }
});

test("comment shortcuts preserve CRLF, multiple selections and atomic undo", () => {
  const source = "  one\r\n    two\r\nthree";
  const session = new TextEditingSession(source);
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().language("wren")).state.content.codeEditor,
    'comment shortcuts preserve CRLF, multiple selections and atomic undo requires widgetKernel(new CodeEditor().language("wren")).state.content.codeEditor',
  );
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  const selected = [
    { anchor: 0, focus: 14 },
    { anchor: 19, focus: 19 },
  ];
  apply({ type: "select-ranges", ranges: selected, primary: 1 });
  const toggle: EditingInput = {
    type: "key",
    key: "/",
    modifiers: { ...modifiers, meta: true },
    platform: "mac",
  };
  expect(apply(toggle).document).toBe("  // one\r\n  //   two\r\n// three");
  expect(apply(toggle).document).toBe(source);
  apply({ type: "command", action: { type: "undo" } });
  const restored = apply({ type: "command", action: { type: "undo" } });
  expect(restored.document).toBe(source);
  expect(restored.selections).toEqual(selected);
  session.dispose();
});

test("block comment commands use HTML, Markdown and nested script/style delimiters", () => {
  for (const [source, language, from, to, expected] of [
    ["  <b>one</b>\r\n<p>two</p>", "html", 0, 12, "  <!-- <b>one</b> -->\r\n<p>two</p>"],
    ["# Heading", "markdown", 0, 0, "<!-- # Heading -->"],
    ["<script>\nconst x = 1\n</script>", "html", 9, 9, "<script>\n// const x = 1\n</script>"],
    [
      "<style>\na { color: red }\n</style>",
      "html",
      8,
      8,
      "<style>\n/* a { color: red } */\n</style>",
    ],
  ] as const) {
    const session = new TextEditingSession(source);
    const codeState = requiredFixtureValue(
      widgetKernel(new CodeEditor().language(language)).state.content.codeEditor,
      "block comment commands use HTML, Markdown and nested script/style delimiters requires widgetKernel(new CodeEditor().language(language)).state.content.codeEditor",
    );
    const apply = (input: EditingInput) =>
      session.apply({ input }, false, { code: true, codeState });
    apply({ type: "select", anchor: from, focus: to });
    const toggle: EditingInput = {
      type: "key",
      key: "/",
      modifiers: { ...modifiers, ctrl: true },
      platform: "other",
    };
    expect(apply(toggle).document).toBe(expected);
    if (source.includes("const x"))
      expect(apply({ type: "read" }).state.selection).toEqual({ anchor: 12, focus: 12 });
    expect(apply(toggle).document).toBe(source);
    session.dispose();
  }
});

test("selected block comments round trip and unsupported/read-only sources stay unchanged", () => {
  const session = new TextEditingSession("hello world");
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().language("wren")).state.content.codeEditor,
    'selected block comments round trip and unsupported/read-only sources stay unchanged requires widgetKernel(new CodeEditor().language("wren")).state.content.codeEditor',
  );
  const apply = (input: EditingInput, readOnly = false) =>
    session.apply({ input }, readOnly, { code: true, codeState });
  apply({ type: "select", anchor: 5, focus: 0 });
  const block: EditingInput = {
    type: "key",
    key: "A",
    modifiers: { ...modifiers, alt: true, shift: true },
  };
  expect(apply(block).document).toBe("/* hello */ world");
  expect(apply(block).document).toBe("hello world");
  expect(apply(block, true).document).toBe("hello world");
  session.dispose();
  for (const language of [null, "json"] as const) {
    const plain = new TextEditingSession("{}");
    const result = plain.apply({ input: block }, false, {
      code: true,
      codeState: requiredFixtureValue(
        widgetKernel(new CodeEditor().language(language)).state.content.codeEditor,
        "selected block comments round trip and unsupported/read-only sources stay unchanged requires widgetKernel(new CodeEditor().language(language)).state.content.codeEditor",
      ),
    });
    expect(result.handled).toBe(false);
    expect(result.document).toBe("{}");
    plain.dispose();
  }
});

test("diagnostics and debugger details coexist without redirecting the debugger link", () => {
  const session = new TextEditingSession("value");
  const codeState = requiredFixtureValue(
    widgetKernel(
      new CodeEditor()
        .dataTips(true)
        .dataTip({ line: 1, col: 1, text: "42", detail: "A number", link: "Inspect" })
        .diagnostics([
          { line: 1, col: 1, endCol: 6, severity: "warning", message: "Deprecated name" },
        ]),
    ).state.content.codeEditor,
    'diagnostics and debugger details coexist without redirecting the debugger link requires widgetKernel(new CodeEditor() .dataTips(true) .dataTip({ line: 1, col: 1, text: "42", detail: "A num',
  );
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  const view = apply({ type: "hover", offset: 2 });
  expect(view.diagnostics).toEqual([
    { from: 0, to: 5, severity: "warning", message: "Deprecated name" },
  ]);
  expect(view.dataTip).toMatchObject({
    text: "warning: Deprecated name",
    detail: "42\n\nA number",
    link: "Inspect",
  });
  for (const key of ["Shift", "Unidentified"]) {
    const unchanged = apply({
      type: "key",
      key,
      platform: "mac",
      modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    });
    expect(unchanged.handled).toBe(false);
    expect(unchanged.hover).toEqual(view.hover);
    expect(unchanged.dataTip).toEqual(view.dataTip);
  }
  expect(apply({ type: "data-tip-link" }).intent).toEqual({
    type: "data-tip-link",
    line: 1,
    col: 1,
  });
  session.dispose();
});

test("diagnostic hover reports overlapping messages without debugger tips and tracks committed edits", () => {
  const session = new TextEditingSession("head\r\nvalue\r\n");
  const codeState = requiredFixtureValue(
    widgetKernel(
      new CodeEditor().diagnostics([
        { line: 2, col: 1, endCol: 6, severity: "error", message: "Unknown value" },
        { line: 2, col: 2, endCol: 4, severity: "warning", message: "Check spelling" },
      ]),
    ).state.content.codeEditor,
    'diagnostic hover reports overlapping messages without debugger tips and tracks committed edits requires widgetKernel(new CodeEditor().diagnostics([ { line: 2, col: 1, endCol: 6, severity: "error", message',
  );
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  expect(apply({ type: "hover", offset: 7 }).dataTip).toMatchObject({
    offset: 6,
    text: "error: Unknown value\nwarning: Check spelling",
    line: 2,
    col: 1,
  });
  expect(apply({ type: "hover", offset: 11 }).dataTip).toBeNull();
  apply({ type: "select", anchor: 0, focus: 0 });
  apply({ type: "text", text: "prefix\n" });
  expect(apply({ type: "hover", offset: 14 }).dataTip).toMatchObject({ offset: 13, line: 3 });
  expect(apply({ type: "hover", offset: null }).dataTip).toBeNull();
  apply({ type: "hover", offset: 14 });
  expect(apply({ type: "preedit", text: "仮", start: 1, length: 0 }).dataTip).toBeNull();
  session.dispose();
});

test("a press of either button takes the data tip away", () => {
  const session = new TextEditingSession("value");
  const codeState = requiredFixtureValue(
    widgetKernel(
      new CodeEditor()
        .dataTips(true)
        .dataTip({ line: 1, col: 1, text: "42" })
        .diagnostics([{ line: 1, col: 1, endCol: 6, severity: "error", message: "Unknown" }]),
    ).state.content.codeEditor,
    "a press of either button takes the data tip away requires a code editor's state",
  );
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  for (const phase of ["down", "context"] as const) {
    const shown = apply({ type: "hover", offset: 2 });
    expect(shown.hover).not.toBeNull();
    expect(shown.dataTip).not.toBeNull();
    const after = apply({ type: "pointer", phase, offset: 2, extend: false, add: false });
    expect(after.hover).toBeNull();
    expect(after.dataTip).toBeNull();
    apply({ type: "pointer", phase: "up", offset: 2, extend: false, add: false });
  }
  session.dispose();
});

test("execution navigation is retained once per authored change without moving selection or history", () => {
  const session = new TextEditingSession("one\r\ntwo\r\nthree");
  let codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor()).state.content.codeEditor,
    "execution navigation is retained once per authored change without moving selection or history requires widgetKernel(new CodeEditor()).state.content.codeEditor",
  );
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  apply({ type: "select", anchor: 1, focus: 2 });
  codeState = { ...codeState, executionLine: 3 };
  const marked = apply({ type: "read" });
  expect(marked.executionReveal).toEqual({ revision: 1, offset: 10 });
  expect(marked.state.selection).toEqual({ anchor: 1, focus: 2 });
  expect(marked.changed).toBe(false);
  expect(apply({ type: "read" }).executionReveal).toEqual(marked.executionReveal);
  apply({ type: "select", anchor: 0, focus: 0 });
  const edited = apply({ type: "text", text: "x" });
  expect(edited.executionReveal).toEqual({ revision: 1, offset: 11 });
  codeState = { ...codeState, executionLine: null };
  expect(apply({ type: "read" }).executionReveal).toBeNull();
  codeState = { ...codeState, executionLine: 2 };
  expect(apply({ type: "read" }).executionReveal).toEqual({ revision: 2, offset: 6 });
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("one\r\ntwo\r\nthree");
  session.dispose();
});

test("command line emits one submit or boundary-history intent without changing document history", () => {
  const codeState = requiredFixtureValue(
    widgetKernel(new CodeEditor().commandLine()).state.content.codeEditor,
    "command line emits one submit or boundary-history intent without changing document history requires widgetKernel(new CodeEditor().commandLine()).state.content.codeEditor",
  );
  const session = new TextEditingSession("first\nlast");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true, codeState });
  const submitted = apply({ type: "key", key: "Enter", modifiers });
  expect(submitted.intent).toEqual({ type: "submit", document: "first\nlast" });
  expect(submitted.changed).toBe(false);
  expect(apply({ type: "read" }).intent).toBeNull();
  expect(apply({ type: "key", key: "ArrowUp", modifiers }).intent).toEqual({
    type: "history",
    direction: "previous",
  });
  apply({ type: "select", anchor: 8, focus: 8 });
  expect(apply({ type: "key", key: "ArrowDown", modifiers }).intent).toEqual({
    type: "history",
    direction: "next",
  });
  expect(apply({ type: "key", key: "ArrowUp", modifiers }).intent).toBeNull();
  apply({ type: "select", anchor: 0, focus: 3 });
  expect(apply({ type: "key", key: "ArrowUp", modifiers }).intent).toBeNull();
  apply({ type: "select", anchor: 0, focus: 0 });
  const newline = apply({
    type: "key",
    key: "Enter",
    modifiers: { ...modifiers, shift: true },
  });
  expect(newline.intent).toBeNull();
  expect(newline.document).toBe("\nfirst\nlast");
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("first\nlast");
  session.dispose();
});
const driver = (text: string) => {
  const session = new TextEditingSession(text);
  return {
    session,
    apply: (input: EditingInput, readOnly = false) => session.apply({ input }, readOnly),
  };
};

test("directional selection replacement and undo restore text and selection", () => {
  const { apply } = driver("one two");
  apply({ type: "select", anchor: 7, focus: 4 });
  expect(apply({ type: "copy" }).result).toEqual({
    type: "string",
    value: "two",
  });
  expect(apply({ type: "text", text: "three" }).document).toBe("one three");
  const undone = apply({ type: "command", action: { type: "undo" } });
  expect(undone.document).toBe("one two");
  expect(undone.state.selection).toEqual({ anchor: 7, focus: 4 });
  expect(apply({ type: "command", action: { type: "redo" } }).document).toBe("one three");
});

test("preedit replaces selection visually, commits once, cancels without a document edit", () => {
  const { apply } = driver("aXXb");
  apply({ type: "select", anchor: 1, focus: 3 });
  const preview = apply({ type: "preedit", text: "に", start: 1, length: 0 });
  expect(preview.document).toBe("aXXb");
  expect(preview.state.text).toBe("aにb");
  expect(preview.changed).toBe(false);
  expect(apply({ type: "key", key: "Backspace", modifiers }).handled).toBe(false);
  expect(apply({ type: "text", text: "日本" }).document).toBe("a日本b");
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("aXXb");
  apply({ type: "preedit", text: "cancel", start: 0, length: 0 });
  expect(apply({ type: "cancel-composition" }).state.text).toBe("aXXb");
});

test("grapheme deletion does not split combining marks, emoji families or CRLF", () => {
  for (const cluster of ["e\u0301", "👨‍👩‍👧‍👦", "🇯🇵", "\r\n"]) {
    const { apply } = driver(`x${cluster}`);
    apply({
      type: "select",
      anchor: cluster.length + 1,
      focus: cluster.length + 1,
    });
    expect(apply({ type: "key", key: "Backspace", modifiers }).document).toBe("x");
  }
});

test("vertical navigation retains desired column across short lines", () => {
  const { apply } = driver("abcd\nx\nabcdef");
  apply({ type: "select", anchor: 4, focus: 4 });
  expect(apply({ type: "key", key: "ArrowDown", modifiers }).state.selection.focus).toBe(6);
  expect(apply({ type: "key", key: "ArrowDown", modifiers }).state.selection.focus).toBe(11);
});

test("read-only input and stale mounted lifetimes cannot mutate documents", () => {
  const a = driver("original");
  const stale = a.apply({ type: "read" }).session;
  expect(a.apply({ type: "text", text: "bad" }, true).document).toBe("original");
  const b = driver("replacement");
  expect(() => b.session.apply({ session: stale, input: { type: "text", text: "bad" } })).toThrow(
    "inactive mounted session",
  );
  a.session.dispose();
  expect(() => a.apply({ type: "text", text: "late" })).toThrow("inactive mounted session");
});

test("deferred replacement cannot overwrite an intervening IME commit", () => {
  const { apply } = driver("original");
  apply({ type: "select", anchor: 8, focus: 8 });
  const composing = apply({ type: "preedit", text: "に", start: 1, length: 0 });
  const request = {
    type: "editing-replacement-request" as const,
    session: composing.session,
    request: createReplacementRequestId(),
    baseRevision: composing.state.revision,
    text: "replacement",
    selection: { anchor: 0, focus: 0 },
    composition: "defer" as const,
    undo: "preserve" as const,
  };
  expect(apply({ type: "replacement", request }).replacementAcknowledgment?.type).toBe(
    "editing-replacement-deferred",
  );
  const committed = apply({ type: "text", text: "日本" });
  expect(committed.document).toBe("original日本");
  expect(committed.replacementAcknowledgment).toMatchObject({
    type: "editing-replacement-rejected",
    reason: "stale-base-revision",
  });
  expect(apply({ type: "read" }).state.revision).toBe(committed.state.revision);
});

test("replacement can cancel composition and explicitly reset undo", () => {
  const { apply } = driver("old");
  apply({ type: "text", text: "edited" });
  const previous = apply({
    type: "preedit",
    text: "pending",
    start: 7,
    length: 0,
  });
  const next = apply({
    type: "replacement",
    request: {
      type: "editing-replacement-request",
      session: previous.session,
      request: createReplacementRequestId(),
      baseRevision: previous.state.revision,
      text: "new\r\n",
      selection: { anchor: 3, focus: 0 },
      composition: "cancel",
      undo: "reset",
    },
  });
  expect(next.document).toBe("new\r\n");
  expect(next.state.composing).toBeNull();
  expect(next.state.selection).toEqual({ anchor: 3, focus: 0 });
  expect(next.replacementAcknowledgment).toMatchObject({
    type: "editing-replacement-applied",
    undo: "reset",
  });
  expect(apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
    type: "boolean",
    value: false,
  });
});

test("single-line and max-length constraints never split a grapheme or accept a newline", () => {
  const session = new TextEditingSession("");
  const apply = (input: EditingInput) =>
    session.apply({ input }, false, {
      singleLine: true,
      maxLength: 3,
      code: false,
    });
  expect(apply({ type: "text", text: "a\r\n😀b" }).document).toBe("a😀");
  expect(apply({ type: "key", key: "Enter", modifiers }).handled).toBe(false);
  expect(apply({ type: "key", key: "Tab", modifiers }).handled).toBe(false);
  expect(apply({ type: "text", text: "more" }).document).toBe("a😀");
});

test("secondary selection changes advance the editing revision without changing the primary caret", () => {
  const { apply } = driver("one two three");
  const before = apply({ type: "read" });
  const next = apply({
    type: "select-ranges",
    ranges: [
      { anchor: 0, focus: 0 },
      { anchor: 4, focus: 7 },
    ],
    primary: 0,
  });
  expect(next.state.selection).toEqual(before.state.selection);
  expect(next.selectionChanged).toBe(true);
  expect(next.state.revision).toBe(before.state.revision + 1);
  expect(apply({ type: "read" }).state.revision).toBe(next.state.revision);
});

test("code indentation deduplicates selected lines and excludes a trailing line-start endpoint", () => {
  const session = new TextEditingSession("one\r\n  two\r\nthree");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  apply({
    type: "select-ranges",
    ranges: [
      { anchor: 0, focus: 5 },
      { anchor: 7, focus: 10 },
    ],
    primary: 0,
  });
  expect(apply({ type: "key", key: "Tab", modifiers }).document).toBe("  one\r\n    two\r\nthree");
  expect(
    apply({ type: "key", key: "Tab", modifiers: { ...modifiers, shift: true } }).document,
  ).toBe("one\r\n  two\r\nthree");
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe(
    "  one\r\n    two\r\nthree",
  );
});

test("code newline indents independently at each caret as one reversible edit", () => {
  const session = new TextEditingSession("if (x) {\r\n  foo {\r\n}");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  apply({
    type: "select-ranges",
    ranges: [
      { anchor: 8, focus: 8 },
      { anchor: 17, focus: 17 },
    ],
    primary: 1,
  });
  const next = apply({ type: "key", key: "Enter", modifiers });
  expect(next.document).toBe("if (x) {\r\n  \r\n  foo {\r\n    \r\n}");
  const restored = apply({ type: "command", action: { type: "undo" } });
  expect(restored.document).toBe("if (x) {\r\n  foo {\r\n}");
  expect(restored.selections).toEqual([
    { anchor: 8, focus: 8 },
    { anchor: 17, focus: 17 },
  ]);
});

test("bookmarks follow insertions and undo, navigate with wraparound, and clear on replacement", () => {
  const { apply, session } = driver("first\nsecond\nthird");
  const command = (action: CodeEditorAction) => apply({ type: "command", action });
  command({ type: "set-selection", line: 2, col: 3 });
  command({ type: "toggle-bookmark" });
  command({ type: "set-selection", line: 1, col: 1 });
  apply({ type: "text", text: "intro\n" });
  command({ type: "next-bookmark" });
  expect(command({ type: "read-selection" }).result).toEqual({
    type: "selection",
    value: { line: 3, col: 1 },
  });
  command({ type: "undo" });
  command({ type: "previous-bookmark" });
  expect(command({ type: "read-selection" }).result).toEqual({
    type: "selection",
    value: { line: 2, col: 1 },
  });
  expect(command({ type: "count-bookmarks" }).result).toEqual({
    type: "number",
    value: 1,
  });
  session.synchronize("new document");
  expect(command({ type: "count-bookmarks" }).result).toEqual({
    type: "number",
    value: 0,
  });
});

test("a document the program replaces is a step under the name it gave", () => {
  const session = new TextEditingSession("now");
  const command = (action: CodeEditorAction) =>
    session.apply({ input: { type: "command", action } }, false, { code: true });
  const steps = () => {
    const { result } = command({ type: "read-history" });
    return result?.type === "history" ? result.value.undo.map(({ label }) => label) : null;
  };
  command({ type: "label-next-edit", label: "Restore Draft 1" });
  command({ type: "type-text", text: "!" }); // the user goes on meanwhile
  session.synchronize("draft 1");
  expect(steps()).toEqual(["Typing", "Restore Draft 1"]);
  session.synchronize("something else"); // the name was for one step
  expect(steps()).toEqual(["Typing", "Restore Draft 1", "Edit"]);
  session.dispose();
});

test("the caret is not inside a character of a text the program shows", () => {
  /** The caret's column in `after`, from its column in `before`. */
  const columnIn = (before: string, col: number, after: string) => {
    const session = new TextEditingSession(before);
    const command = (action: CodeEditorAction) =>
      session.apply({ input: { type: "command", action } }, false, { code: true });
    command({ type: "set-selection", line: 1, col });
    session.synchronize(after);
    const { result } = command({ type: "read-selection" });
    session.dispose();
    return result?.type === "selection" ? result.value.col : null;
  };
  expect(columnIn("abcd", 3, "x😀y")).toBe(2);
  expect(columnIn("abcdef", 4, "👨‍👩")).toBe(1);
  // Beside one that only begins like the other it stays where it was.
  expect(columnIn("a😀b", 4, "a😁b")).toBe(4);
});

test("texts the program shows one after the other under one name are one step", () => {
  const session = new TextEditingSession("one\n");
  const command = (action: CodeEditorAction) =>
    session.apply({ input: { type: "command", action } }, false, { code: true });
  const show = (text: string) => {
    command({ type: "label-next-edit", label: "File changed" });
    session.synchronize(text);
  };
  show("one\ntwo\n");
  command({ type: "set-selection", line: 2, col: 2 });
  show("zero\none\ntwo\nthree\n");
  // The caret is still in the word it was in.
  expect(command({ type: "read-selection" }).result).toEqual({
    type: "selection",
    value: { line: 3, col: 2 },
  });
  expect(command({ type: "undo" }).document).toBe("one\n");
  expect(command({ type: "redo" }).document).toBe("zero\none\ntwo\nthree\n");
  session.dispose();
});

test("scripting insertion commands preserve browser newline semantics", () => {
  const a = driver("first\n");
  expect(
    a.apply({
      type: "command",
      action: { type: "append-line", text: "second" },
    }).document,
  ).toBe("first\n\nsecond");
  const b = driver("first");
  const inserted = b.apply({
    type: "command",
    action: { type: "insert-at-end", text: "second", cursorOffset: 2 },
  });
  expect(inserted.document).toBe("first\nsecond\n");
  expect(inserted.state.selection).toEqual({ anchor: 8, focus: 8 });
});

test("search replacement applies original non-overlapping matches in one undo step", () => {
  const { apply } = driver("one ONE someone\r\none");
  apply({ type: "command", action: { type: "open-search" } });
  const found = apply({
    type: "search",
    input: {
      action: "update",
      query: { text: "one", replacement: "two", wholeWord: true },
    },
  });
  expect(found.search.matches).toHaveLength(3);
  expect(found.state.selection).toEqual({ anchor: 0, focus: 3 });
  expect(apply({ type: "search", input: { action: "replace-all" } }).document).toBe(
    "two two someone\r\ntwo",
  );
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe(
    "one ONE someone\r\none",
  );
  expect(apply({ type: "search", input: { action: "replace-all" } }, true).document).toBe(
    "one ONE someone\r\none",
  );
});

test("toolkit search values do not change document undo until replacement", () => {
  const { apply } = driver("one two one");
  apply({ type: "command", action: { type: "open-search" } });
  const committed = apply({
    type: "search",
    input: { action: "update", query: { text: "one", replacement: "three" } },
  });
  expect(committed.document).toBe("one two one");
  expect(committed.search.matches).toHaveLength(2);
  expect(apply({ type: "command", action: { type: "can-undo" } }).result).toEqual({
    type: "boolean",
    value: false,
  });
  expect(apply({ type: "search", input: { action: "replace-all" } }).document).toBe(
    "three two three",
  );
  apply({ type: "search", input: { action: "close" } });
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("one two one");
});

test("word and line pointer selections extend by their original unit in both directions", () => {
  const { session, apply } = driver("one two three\r\nnext line\nlast");
  const pointer = (phase: "down" | "move" | "up", offset: number, clicks = 1, add = false) =>
    apply({ type: "pointer", phase, offset, clicks, add, extend: false });
  expect(pointer("down", 5, 2).state.selection).toEqual({
    anchor: 4,
    focus: 7,
  });
  expect(pointer("move", 11).state.selection).toEqual({ anchor: 4, focus: 13 });
  expect(pointer("move", 1).state.selection).toEqual({ anchor: 7, focus: 0 });
  pointer("up", 0);
  expect(pointer("move", 20).handled).toBe(false);
  expect(pointer("down", 18, 3).state.selection).toEqual({
    anchor: 15,
    focus: 25,
  });
  expect(pointer("move", 3).state.selection).toEqual({ anchor: 25, focus: 0 });
  pointer("up", 0);
  pointer("down", 5, 2);
  pointer("up", 0);
  expect(pointer("down", 17, 2, true).selections).toEqual([
    { anchor: 4, focus: 7 },
    { anchor: 15, focus: 19 },
  ]);
  expect(apply({ type: "text", text: "X" }).document).toBe("one X three\r\nX line\nlast");
  session.dispose();
});

test("a right press moves the caret there, unless it is inside the selection", () => {
  const { session, apply } = driver("one two three");
  const press = (offset: number) =>
    apply({ type: "pointer", phase: "context", offset, extend: false, add: false }).selections;
  const select = (anchor: number, focus: number) =>
    apply({ type: "select-ranges", ranges: [{ anchor, focus }], primary: 0 });
  expect(press(5)).toEqual([{ anchor: 5, focus: 5 }]);
  select(7, 4);
  for (const inside of [4, 5, 7]) expect(press(inside)).toEqual([{ anchor: 7, focus: 4 }]);
  expect(press(9)).toEqual([{ anchor: 9, focus: 9 }]);
  // It starts no drag.
  expect(
    apply({ type: "pointer", phase: "move", offset: 2, extend: false, add: false }).handled,
  ).toBe(false);
  // Several carets become the one that was pressed.
  apply({
    type: "select-ranges",
    ranges: [
      { anchor: 0, focus: 0 },
      { anchor: 4, focus: 7 },
    ],
    primary: 0,
  });
  expect(press(5)).toHaveLength(2);
  expect(press(0)).toEqual([{ anchor: 0, focus: 0 }]);
  session.dispose();
});

test("host reconciliation applies input constraints and maps directional selections atomically", () => {
  const session = new TextEditingSession("abXYcd");
  const constraints = { singleLine: true, maxLength: 8 };
  const result = session.apply(
    {
      input: {
        type: "reconcile",
        base: "abXYcd",
        edit: { from: 2, to: 4, text: "q\r\n👨‍👩‍👦z" },
        selection: { anchor: 7, focus: 3 },
      },
    },
    false,
    constraints,
  );
  expect(result.document).toBe("abqcd");
  expect(result.state.selection).toEqual({ anchor: 3, focus: 3 });
  const undone = session.apply(
    { input: { type: "command", action: { type: "undo" } } },
    false,
    constraints,
  );
  expect(undone.document).toBe("abXYcd");
  expect(
    session.apply(
      {
        input: {
          type: "reconcile",
          base: "abXYcd",
          edit: { from: 2, to: 4, text: "\n" },
          selection: { anchor: 3, focus: 3 },
        },
      },
      false,
      constraints,
    ).document,
  ).toBe("abXYcd");
  expect(
    session.apply(
      {
        input: {
          type: "reconcile",
          base: "abXYcd",
          edit: { from: 2, to: 4, text: "" },
          selection: { anchor: 2, focus: 2 },
        },
      },
      false,
      constraints,
    ).document,
  ).toBe("abcd");
  session.dispose();
});

test("paired code delimiters wrap multicursor selections and undo atomically", () => {
  const session = new TextEditingSession("alpha beta");
  const apply = (input: EditingInput) =>
    session.apply({ input }, false, { code: true, language: "wren" });
  apply({
    type: "select-ranges",
    ranges: [
      { anchor: 5, focus: 0 },
      { anchor: 6, focus: 10 },
    ],
    primary: 1,
  });
  const wrapped = apply({ type: "text", text: "(" });
  expect(wrapped.document).toBe("(alpha) (beta)");
  expect(wrapped.selections).toEqual([
    { anchor: 6, focus: 1 },
    { anchor: 9, focus: 13 },
  ]);
  const undone = apply({ type: "command", action: { type: "undo" } });
  expect(undone.document).toBe("alpha beta");
  expect(undone.selections).toEqual([
    { anchor: 5, focus: 0 },
    { anchor: 6, focus: 10 },
  ]);
  session.dispose();
});

test("generated closing delimiters follow typing and empty pairs delete together", () => {
  const session = new TextEditingSession("");
  const apply = (input: EditingInput) =>
    session.apply({ input }, false, { code: true, language: "wren" });
  expect(apply({ type: "text", text: "(" }).document).toBe("()");
  expect(apply({ type: "text", text: "name" }).document).toBe("(name)");
  const skipped = apply({ type: "text", text: ")" });
  expect(skipped.document).toBe("(name)");
  expect(skipped.state.selection).toEqual({ anchor: 6, focus: 6 });
  expect(apply({ type: "text", text: "[" }).document).toBe("(name)[]");
  expect(apply({ type: "key", key: "Backspace", modifiers }).document).toBe("(name)");
  expect(apply({ type: "command", action: { type: "undo" } }).document).toBe("(name)[]");
  session.dispose();
});

test("delimiter typing preserves paste and composition and avoids literals and word apostrophes", () => {
  const check = (text: string, offset: number, input: EditingInput, expected: string) => {
    const session = new TextEditingSession(text);
    session.apply({ input: { type: "select", anchor: offset, focus: offset } }, false);
    expect(session.apply({ input }, false, { code: true, language: "wren" }).document).toBe(
      expected,
    );
    session.dispose();
  };
  check("don't", 3, { type: "text", text: "'" }, "don''t");
  check('"hello"', 3, { type: "text", text: "(" }, '"he(llo"');
  check("// comment", 5, { type: "text", text: "(" }, "// co(mment");
  check("// comment", 10, { type: "text", text: "(" }, "// comment(");
  check('"unfinished', 11, { type: "text", text: "(" }, '"unfinished(');
  check("/* done */", 10, { type: "text", text: "(" }, "/* done */()");
  check("", 0, { type: "text", text: "(", label: "Paste" }, "(");
  const session = new TextEditingSession("");
  session.apply({ input: { type: "preedit", text: "(", start: 1, length: 0 } }, false, {
    code: true,
  });
  expect(
    session.apply({ input: { type: "text", text: "(" } }, false, { code: true }).document,
  ).toBe("(");
  session.dispose();
});

test("newline between paired delimiters indents each caret and preserves CRLF with atomic undo", () => {
  const session = new TextEditingSession("{}\r\n  {}");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  apply({
    type: "select-ranges",
    ranges: [
      { anchor: 1, focus: 1 },
      { anchor: 7, focus: 7 },
    ],
    primary: 1,
  });
  const result = apply({ type: "key", key: "Enter", modifiers });
  // The final line has no terminator of its own; inherit the preceding CRLF
  // instead of introducing LF into an otherwise CRLF document.
  expect(result.document).toBe("{\r\n  \r\n}\r\n  {\r\n    \r\n  }");
  expect(result.selections).toEqual([
    { anchor: 5, focus: 5 },
    { anchor: 19, focus: 19 },
  ]);
  const undone = apply({ type: "command", action: { type: "undo" } });
  expect(undone.document).toBe("{}\r\n  {}");
  expect(undone.selections).toEqual([
    { anchor: 1, focus: 1 },
    { anchor: 7, focus: 7 },
  ]);
  session.dispose();
});

test("active lines follow empty carets, deduplicate rows and exclude ordinary inputs", () => {
  const session = new TextEditingSession("one\r\n\nlast");
  const select: EditingInput = {
    type: "select-ranges",
    ranges: [
      { anchor: 0, focus: 0 },
      { anchor: 2, focus: 2 },
      { anchor: 5, focus: 5 },
      { anchor: 7, focus: 9 },
    ],
    primary: 0,
  };
  expect(session.apply({ input: select }, false, { code: true }).activeLines).toEqual([
    { from: 0, to: 3 },
    { from: 5, to: 5 },
  ]);
  expect(session.apply({ input: { type: "read" } }, false, { code: false }).activeLines).toEqual(
    [],
  );
  session.dispose();
});

test("line-boundary deletion is atomic, honors shaped wraps and restores original carets on undo", () => {
  const { apply } = driver("first\r\nsecond\r\nthird");
  const ranges = [
    { anchor: 5, focus: 5 },
    { anchor: 13, focus: 13 },
  ];
  apply({ type: "select-ranges", ranges, primary: 1 });
  const deleted = apply({
    type: "key",
    key: "Backspace",
    modifiers: { ...modifiers, meta: true },
  });
  expect(deleted.document).toBe("\r\n\r\nthird");
  const undo = apply({ type: "command", action: { type: "undo" } });
  expect(undo.document).toBe("first\r\nsecond\r\nthird");
  expect(undo.selections).toEqual(ranges);
  apply({ type: "select", anchor: 7, focus: 7 });
  expect(
    apply({
      type: "key",
      key: "Backspace",
      modifiers: { ...modifiers, meta: true },
    }).document,
  ).toBe("firstsecond\r\nthird");
  apply({ type: "command", action: { type: "undo" } });
  apply({ type: "select", anchor: 9, focus: 9 });
  const visual = [{ x: 0, up: 0, down: 0, start: 8, end: 11, pageUp: 0, pageDown: 0 }];
  expect(
    apply({
      type: "key",
      key: "Delete",
      modifiers: { ...modifiers, meta: true },
      visual,
    }).document,
  ).toBe("first\r\nsend\r\nthird");
  const restored = apply({ type: "command", action: { type: "undo" } });
  expect(restored.state.selection).toEqual({ anchor: 9, focus: 9 });
  expect(
    apply(
      {
        type: "key",
        key: "Delete",
        modifiers: { ...modifiers, meta: true },
        visual,
      },
      true,
    ).document,
  ).toBe(restored.document);
});

test("character, word and paired deletion undo preserves the original directional selection", () => {
  for (const [text, anchor, focus, mods, expected] of [
    ["ab", 2, 2, modifiers, "a"],
    ["one two", 7, 7, { ...modifiers, alt: true }, "one "],
    ["one two", 7, 4, modifiers, "one "],
  ] as const) {
    const { apply } = driver(text);
    apply({ type: "select", anchor, focus });
    expect(apply({ type: "key", key: "Backspace", modifiers: mods }).document).toBe(expected);
    expect(apply({ type: "command", action: { type: "undo" } }).state.selection).toEqual({
      anchor,
      focus,
    });
  }
  const session = new TextEditingSession("()");
  session.apply({ input: { type: "select", anchor: 1, focus: 1 } });
  expect(
    session.apply({ input: { type: "key", key: "Backspace", modifiers } }, false, { code: true })
      .document,
  ).toBe("");
  expect(
    session.apply({ input: { type: "command", action: { type: "undo" } } }).state.selection,
  ).toEqual({ anchor: 1, focus: 1 });
  session.dispose();
});

test("vertical cursor shortcuts preserve desired columns, primary caret and atomic undo", () => {
  const session = new TextEditingSession("abcdef\r\nx\r\nuvwxyz");
  const apply = (input: EditingInput, readOnly = false) =>
    session.apply({ input }, readOnly, { code: true });
  const key = (key: string) =>
    apply({ type: "key", key, modifiers: { ...modifiers, meta: true, alt: true } }, true);
  apply({ type: "select", anchor: 4, focus: 4 });
  expect(key("ArrowDown").selections).toEqual([
    { anchor: 4, focus: 4 },
    { anchor: 9, focus: 9 },
  ]);
  const expanded = key("ArrowDown");
  expect(expanded.selections).toEqual([
    { anchor: 4, focus: 4 },
    { anchor: 9, focus: 9 },
    { anchor: 15, focus: 15 },
  ]);
  expect(expanded.primarySelection).toBe(2);
  expect(key("ArrowDown").handled).toBe(false);
  expect(apply({ type: "text", text: "X" }).document).toBe("abcdXef\r\nxX\r\nuvwxXyz");
  const restored = apply({ type: "command", action: { type: "undo" } });
  expect(restored.selections).toEqual(expanded.selections);
  expect(restored.primarySelection).toBe(2);
  expect(apply({ type: "key", key: "Escape", modifiers }).selections).toEqual([
    { anchor: 15, focus: 15 },
  ]);
  apply({
    type: "select-ranges",
    ranges: [
      { anchor: 2, focus: 0 },
      { anchor: 15, focus: 13 },
    ],
    primary: 0,
  });
  const simplified = apply({ type: "key", key: "Escape", modifiers });
  expect(simplified.selections).toEqual([{ anchor: 2, focus: 0 }]);
  expect(apply({ type: "key", key: "Escape", modifiers }).selections).toEqual([
    { anchor: 0, focus: 0 },
  ]);
  expect(apply({ type: "key", key: "Escape", modifiers }).handled).toBe(false);
  session.dispose();
});

test("adding cursors uses logical-row host geometry rather than a wrap within the current line", () => {
  const session = new TextEditingSession("abcdef\nx\nuvwxyz");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  apply({ type: "select", anchor: 4, focus: 4 });
  const visual = [
    {
      x: 42,
      start: 3,
      end: 6,
      up: 1,
      down: 6,
      cursorAbove: null,
      cursorBelow: 8,
      pageUp: 0,
      pageDown: 14,
    },
  ];
  const added = apply({
    type: "key",
    key: "ArrowDown",
    modifiers: { ...modifiers, ctrl: true, alt: true },
    visual,
  });
  expect(added.selections).toEqual([
    { anchor: 4, focus: 4 },
    { anchor: 8, focus: 8 },
  ]);
  expect(added.preferredVisualX).toEqual([42, 42]);
  session.dispose();
});

test("code selection undo shortcuts traverse selection and document history on both platforms", () => {
  for (const platform of ["mac", "other"] as const) {
    const session = new TextEditingSession("abc");
    const apply = (input: EditingInput, readOnly = false) =>
      session.apply({ input }, readOnly, { code: true });
    const undo: EditingInput = {
      type: "key",
      key: "u",
      platform,
      modifiers: { ...modifiers, meta: platform === "mac", ctrl: platform === "other" },
    };
    const redo: EditingInput = {
      type: "key",
      key: "u",
      platform,
      modifiers: {
        ...modifiers,
        meta: platform === "mac",
        shift: platform === "mac",
        alt: platform === "other",
      },
    };
    apply({ type: "text", text: "X" });
    apply({ type: "select", anchor: 4, focus: 4 });
    expect(apply(undo, true).state.selection).toEqual({ anchor: 1, focus: 1 });
    expect(apply(undo, true).document).toBe("Xabc");
    expect(apply(undo).document).toBe("abc");
    expect(apply(redo).document).toBe("Xabc");
    expect(apply(redo).state.selection).toEqual({ anchor: 4, focus: 4 });
    session.dispose();
  }
});

test("selection history shortcuts leave unrelated modifiers and ordinary input unhandled", () => {
  const session = new TextEditingSession("abc");
  for (const [platform, changes] of [
    ["mac", { meta: true, alt: true }],
    ["other", { ctrl: true, shift: true }],
    ["other", { ctrl: true, alt: true }],
    ["other", { alt: true, shift: true }],
  ] as const) {
    const result = session.apply(
      {
        input: {
          type: "key",
          key: "u",
          platform,
          modifiers: { ...modifiers, ...changes },
        },
      },
      false,
      { code: true },
    );
    expect(result.handled).toBe(false);
    expect(result.document).toBe("abc");
  }
  expect(
    session.apply({
      input: {
        type: "key",
        key: "u",
        platform: "mac",
        modifiers: { ...modifiers, meta: true },
      },
    }).handled,
  ).toBe(false);
  session.dispose();
});

test("selection undo treats repeated keyboard movement as a burst", () => {
  const session = new TextEditingSession("abcdef");
  const key = (key: string, meta = false, shift = false) =>
    session.apply(
      {
        input: {
          type: "key",
          key,
          platform: "mac",
          modifiers: { ...modifiers, meta, shift },
        },
      },
      false,
      { code: true },
    );
  key("ArrowRight");
  key("ArrowRight");
  expect(key("ArrowRight").state.selection.focus).toBe(3);
  expect(key("u", true).state.selection.focus).toBe(0);
  expect(key("u", true, true).state.selection.focus).toBe(3);
  expect(session.apply({ input: { type: "read" } }).document).toBe("abcdef");
  session.dispose();
});

test("replacement identity changes only when a whole-document request is accepted", () => {
  const session = new TextEditingSession("original");
  const apply = (input: EditingInput) => session.apply({ input }, false);
  try {
    const initial = apply({ type: "read" });
    expect(initial.replacementIdentity).toBeNull();
    const request = createReplacementRequestId();
    const replaced = apply({
      type: "replacement",
      request: {
        type: "editing-replacement-request",
        session: initial.session,
        request,
        baseRevision: initial.state.revision,
        text: "original",
        selection: { anchor: 0, focus: 0 },
        composition: "cancel",
        undo: "reset",
      },
    });
    expect(replaced.replacementIdentity).toBe(request);
    expect(apply({ type: "read" }).replacementIdentity).toBe(request);
    expect(apply({ type: "text", text: "x" }).replacementIdentity).toBe(request);
    const stale = apply({
      type: "replacement",
      request: {
        type: "editing-replacement-request",
        session: initial.session,
        request: createReplacementRequestId(),
        baseRevision: initial.state.revision,
        text: "stale",
        selection: { anchor: 0, focus: 0 },
        composition: "cancel",
        undo: "reset",
      },
    });
    expect(stale.replacementAcknowledgment?.type).toBe("editing-replacement-rejected");
    expect(stale.replacementIdentity).toBe(request);
    expect(stale.document).toBe("xoriginal");
    const remote = apply({ type: "remote", edits: [{ from: 0, to: 0, text: "remote " }] });
    expect(remote.document).toBe("remote xoriginal");
    expect(remote.replacementIdentity).toBe(request);
    apply({ type: "preedit", text: "pending", start: 0, length: 7 });
    const composing = apply({ type: "read" });
    const deferred = apply({
      type: "replacement",
      request: {
        type: "editing-replacement-request",
        session: composing.session,
        request: createReplacementRequestId(),
        baseRevision: composing.state.revision,
        text: "deferred",
        selection: { anchor: 0, focus: 0 },
        composition: "defer",
        undo: "reset",
      },
    });
    expect(deferred.replacementAcknowledgment?.type).toBe("editing-replacement-deferred");
    expect(deferred.replacementIdentity).toBe(request);
  } finally {
    session.dispose();
  }
});

test("Unicode navigation shares segmentation across carets and retires it on every document change", () => {
  const source = "e\u0301 👨‍👩‍👧‍👦 word\r\n".repeat(20);
  const session = new TextEditingSession(source);
  const oracle = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  // oxlint-disable-next-line typescript/unbound-method -- Capture before spying; every invocation below uses originalSegment.call(oracle, text).
  const originalSegment = Intl.Segmenter.prototype.segment;
  const segment = spyOn(Intl.Segmenter.prototype, "segment");
  const apply = (input: EditingInput) => session.apply({ input }, false, { code: true });
  const move = () => apply({ type: "key", key: "ArrowRight", modifiers, platform: "mac" });
  try {
    const unit = source.length / 20;
    apply({
      type: "select-ranges",
      ranges: Array.from({ length: 20 }, (_, index) => ({
        anchor: index * unit,
        focus: index * unit,
      })),
      primary: 0,
    });
    for (let step = 0; step < 4; step++) {
      const before = apply({ type: "read" });
      const boundaries = originalSegment.call(oracle, before.document);
      const expected = before.selections.map(({ focus }) => {
        const next = requiredFixtureValue(
          boundaries.containing(focus),
          "Unicode navigation shares segmentation across carets and retires it on every document change requires boundaries.containing(focus)",
        );
        return {
          anchor: next.index + next.segment.length,
          focus: next.index + next.segment.length,
        };
      });
      expect(move().selections).toEqual(expected);
    }
    expect(segment.mock.calls.filter(([text]) => text === source)).toHaveLength(1);

    const checkFresh = (input: EditingInput) => {
      const changed = apply(input);
      apply({ type: "select", anchor: 0, focus: 0 });
      const count = segment.mock.calls.length;
      const expected = requiredFixtureValue(
        originalSegment.call(oracle, changed.document).containing(0),
        "Unicode navigation shares segmentation across carets and retires it on every document change requires originalSegment.call(oracle, changed.document).containing(0)",
      );
      expect(move().state.selection.focus).toBe(expected.segment.length);
      expect(segment.mock.calls.length).toBe(count + 1);
      move();
      expect(segment.mock.calls.length).toBe(count + 1);
    };
    checkFresh({ type: "text", text: "x" });
    checkFresh({ type: "command", action: { type: "undo" } });
    checkFresh({ type: "command", action: { type: "redo" } });
    checkFresh({ type: "remote", edits: [{ from: 0, to: 0, text: "🇨🇦" }] });
    const view = apply({ type: "read" });
    checkFresh({
      type: "replacement",
      request: {
        type: "editing-replacement-request",
        session: view.session,
        request: createReplacementRequestId(),
        baseRevision: view.state.revision,
        text: "👩🏽‍💻 replacement",
        selection: { anchor: 0, focus: 0 },
        composition: "cancel",
        undo: "reset",
      },
    });
  } finally {
    segment.mockRestore();
    session.dispose();
  }
});

test("an edit that leaves lines too long to lay out is refused, and nothing changes", () => {
  const half = "a".repeat(LONG_LINE_LIMIT_UNITS / 2);
  const part = (half + half).slice(10);
  const lines = `${"b".repeat(100)}\n`.repeat(30_000);
  const session = new TextEditingSession(`${part}\n${part}`);
  const apply = (input: EditingInput, wholeLines = true) =>
    session.apply({ input }, false, { code: true, wholeLines });
  try {
    const before = apply({ type: "select", anchor: 1, focus: 2 });
    const refused = (input: EditingInput) => {
      const after = apply(input);
      expect(after.linesTooLong).toBe(true);
      expect(after.changed).toBe(false);
      expect(after.document === before.document).toBe(true);
      expect(after.state.selection).toEqual(before.state.selection);
      expect(session.editState().canUndo).toBe(false);
    };
    refused({ type: "text", text: half, label: "Paste" });
    const joined = lines.replaceAll("\n", "");
    refused({ type: "command", action: { type: "replace-all", text: joined } });
    // Composed text that is refused does not stay as a composition.
    apply({ type: "preedit", text: "x", start: 1, length: 0 });
    const composed = apply({ type: "text", text: half });
    expect(composed.linesTooLong).toBe(true);
    expect(composed.state.composing).toBeNull();
    // Lines that fit, however many.
    const pasted = apply({ type: "text", text: `\n${lines}`, label: "Paste" });
    expect(pasted.linesTooLong).toBeUndefined();
    expect(pasted.document.length).toBe(before.document.length + lines.length);
    // Where only what shows is laid out, any line does.
    expect(apply({ type: "text", text: half + half }, false).changed).toBe(true);
    // A document that holds such a line can be made shorter, not longer.
    expect(apply({ type: "text", text: "c" }).linesTooLong).toBe(true);
    const long = 2 + lines.length;
    apply({ type: "select", anchor: long + 10, focus: long + 20 });
    expect(apply({ type: "cut" }).changed).toBe(true);
  } finally {
    session.dispose();
  }
});
