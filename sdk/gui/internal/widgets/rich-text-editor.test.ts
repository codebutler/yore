import { fixturePromise } from "../../../std/testing/promise.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { bindClipboardHost } from "../../../platform/clipboard.ts";
import { RichTextEditor } from "./rich-text-editor.ts";
import { runEditOperation } from "./widget.ts";

test("RichTextEditor retains only its closed capability profile", () => {
  const editor = new RichTextEditor("word-processor");

  expect(widgetKernel(editor).snapshot()).toMatchObject({
    kind: "rich-text-editor",
    state: {
      layout: { mode: "column", minHeight: { unit: "px", value: 0 } },
      content: { richTextProfile: "word-processor" },
    },
  });
});

test("RichTextEditor routes document commands through its mounted renderer", () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  widgetKernel(editor).mount(renderer, "page");

  editor.setHtml("<p>Hello</p>").format("bold").setEditable(false);
  expect(renderer.commands).toEqual([
    {
      type: "rich-text",
      id: editor.id,
      action: { type: "set-html", html: "<p>Hello</p>" },
    },
    {
      type: "rich-text",
      id: editor.id,
      action: { type: "format", command: "bold" },
    },
    {
      type: "rich-text",
      id: editor.id,
      action: { type: "set-editable", editable: false },
    },
  ]);

  renderer.commandResults.push({
    type: "rich-text",
    result: { type: "string", value: "<p>Hello</p>" },
  });
  expect(editor.getHtml()).toBe("<p>Hello</p>");
});

test("the recording renderer presents seeded rich text before the editor reads it", async () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("text-box").setHtml("<p>First frame</p>");
  widgetKernel(editor).mount(renderer, "slide");

  await editor.whenPresented();
  expect(editor.getHtml()).toBe("<p>First frame</p>");
});

test("RichTextEditor converts renderer events into typed domain callbacks", () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  let inputType = "";
  let failure: unknown;
  editor
    .onError((error) => {
      try {
        error.raise();
      } catch (reason) {
        failure = reason;
      }
    })
    .onInput((sample) => void (inputType = sample.inputType))
    .onPaste((sample) => ({ insertText: sample.text.toUpperCase() }))
    .onCustomLinkPolicy((href) => href.startsWith("yore://"));
  widgetKernel(editor).mount(renderer, "page");

  const originalFailure = { reason: "input rejected" };
  renderer.emit({ type: "rich-text-error", id: editor.id, error: originalFailure });
  expect(failure).toBe(originalFailure);

  expect(
    renderer.emit({
      type: "rich-text-input",
      id: editor.id,
      sample: { inputType: "insertText", data: "a", composing: false },
    }),
  ).toEqual({ type: "ignored" });
  expect(inputType).toBe("insertText");

  expect(
    renderer.emit({
      type: "rich-text-paste",
      id: editor.id,
      sample: { text: "hello", html: "<b>hello</b>", shift: true },
    }),
  ).toEqual({ type: "rich-text-paste", verdict: { insertText: "HELLO" } });
  expect(
    renderer.emit({
      type: "rich-text-url-policy",
      id: editor.id,
      href: "yore://Home/Documents",
    }),
  ).toEqual({ type: "rich-text-url-policy", allowed: true });
});

test("RichTextEditor reports a context-menu request with position and selection", () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  widgetKernel(editor).mount(renderer, "page");
  const sample = {
    clientX: 40,
    clientY: 60,
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    selection: { from: 2, to: 7, direction: "forward" as const },
    selectedText: "llo w",
    link: { from: 0, to: 11, href: "yore://Home", text: "hello world" },
    embed: null,
    editable: true,
  };

  // No handler: the renderer leaves the native menu alone.
  expect(renderer.emit({ type: "rich-text-context-menu", id: editor.id, sample })).toEqual({
    type: "ignored",
  });

  const requests: unknown[] = [];
  editor.onContextMenu((request) => requests.push(request));
  const bounds = { left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 };
  renderer.commandResults.push({ type: "rect", rect: bounds });
  expect(renderer.emit({ type: "rich-text-context-menu", id: editor.id, sample })).toEqual({
    type: "consume",
  });
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    x: 40,
    y: 60,
    bounds,
    modifiers: sample.modifiers,
    selection: sample.selection,
    selectedText: "llo w",
    link: sample.link,
    embed: null,
    editable: true,
  });
});

test("RichTextEditor awaits renderer checkpoints and preserves original failures", async () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  widgetKernel(editor).mount(renderer, "page");
  let resolve!: (html: string) => void;
  const value = new Promise<string>((done) => {
    resolve = done;
  });
  renderer.commandResults.push({ type: "rich-text", result: { type: "string-task", value } });
  const checkpoint = editor.checkpointHtml();
  let settled = false;
  void checkpoint.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(renderer.commands.at(-1)).toEqual({
    type: "rich-text",
    id: editor.id,
    action: { type: "checkpoint-html" },
  });
  resolve("<p>committed</p>");
  expect(await checkpoint).toBe("<p>committed</p>");
  const failure = { kind: "editor failed" };
  renderer.commandResults.push({
    type: "rich-text",
    // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    result: { type: "string-task", value: Promise.reject(failure) },
  });
  expect(await editor.checkpointHtml().catch((error: unknown) => error)).toBe(failure);
});

test("export checkpoints await captured values and preserve renderer failures", async () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  widgetKernel(editor).mount(renderer, "page");
  let resolve!: (value: string) => void;
  renderer.commandResults.push({
    type: "rich-text",
    result: {
      type: "string-task",
      value: new Promise<string>((done) => {
        resolve = done;
      }),
    },
  });
  const html = editor.checkpointStandaloneHtml();
  expect(renderer.commands.at(-1)).toMatchObject({
    action: { type: "checkpoint-html", standalone: true },
  });
  resolve("<p>exported</p>");
  expect(await html).toBe("<p>exported</p>");
  const tree = Object.freeze({
    nodeType: 11,
    namespace: null,
    attributes: Object.freeze({}),
    childNodes: Object.freeze([]),
  });
  renderer.commandResults.push({
    type: "rich-text",
    result: { type: "tree-task", value: Promise.resolve(tree) },
  });
  expect(await editor.checkpointTree()).toBe(tree);
  expect(renderer.commands.at(-1)).toMatchObject({ action: { type: "checkpoint-tree" } });
  const failure = { code: "EXPORT_CHECKPOINT_FAILURE" };
  renderer.commandResults.push({
    type: "rich-text",
    // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    result: { type: "tree-task", value: Promise.reject(failure) },
  });
  expect(await editor.checkpointTree().catch((error: unknown) => error)).toBe(failure);

  const document = { html: "<p>accepted</p>", tree };
  renderer.commandResults.push({
    type: "rich-text",
    result: { type: "document-snapshot-task", value: Promise.resolve(document) },
  });
  expect(await editor.checkpointDocument()).toBe(document);
  expect(renderer.commands.at(-1)).toMatchObject({ action: { type: "checkpoint-document" } });
});

test("document loading waits for admission and preserves failure identity", async () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  widgetKernel(editor).mount(renderer, "page");
  let resolve!: (html: string) => void;
  renderer.commandResults.push({
    type: "rich-text",
    result: {
      type: "string-task",
      value: new Promise<string>((done) => {
        resolve = done;
      }),
    },
  });
  const loading = editor.loadHtml("<P>source</P>");
  let settled = false;
  void loading.then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(renderer.commands.at(-1)).toEqual({
    type: "rich-text",
    id: editor.id,
    action: { type: "load-html", html: "<P>source</P>" },
  });
  resolve("<p>source</p>");
  expect(await loading).toBe("<p>source</p>");
  const failure = { kind: "document admission failed" };
  renderer.commandResults.push({
    type: "rich-text",
    // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    result: { type: "string-task", value: Promise.reject(failure) },
  });
  expect(await editor.loadHtml("bad").catch((error: unknown) => error)).toBe(failure);
});

test("tree loading routes the structural document and awaits its HTML baseline", async () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor");
  widgetKernel(editor).mount(renderer, "page");
  const root = Object.freeze({
    nodeType: 11,
    namespace: null,
    attributes: Object.freeze({}),
    childNodes: Object.freeze([]),
  });
  renderer.commandResults.push({
    type: "rich-text",
    result: { type: "string-task", value: Promise.resolve("<p>admitted</p>") },
  });
  expect(await editor.loadTree(root)).toBe("<p>admitted</p>");
  expect(renderer.commands.at(-1)).toEqual({
    type: "rich-text",
    id: editor.id,
    action: { type: "load-tree", root },
  });
  for (const answer of ["<p>remote</p>", null]) {
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "nullable-string-task", value: Promise.resolve(answer) },
    });
    const content = { tree: root, adoptEquivalentStructure: true };
    expect(await editor.receiveOver(content, "<p>admitted</p>")).toBe(answer);
    expect(renderer.commands.at(-1)).toEqual({
      type: "rich-text",
      id: editor.id,
      action: { type: "receive-over", content, over: "<p>admitted</p>" },
    });
  }
  const caret = { path: [], offset: 0 };
  const state = { html: "", tree: root, at: 4, selection: { anchor: caret, focus: caret } };
  renderer.commandResults.push({
    type: "rich-text",
    result: { type: "document-snapshot-task", value: Promise.resolve(state) },
  });
  expect(await editor.checkpointState()).toBe(state);
  const change = { at: 4, edits: [] };
  for (const answer of [state, null]) {
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "nullable-state-task", value: Promise.resolve(answer) },
    });
    expect(await editor.applyChange(change)).toBe(answer);
    expect(renderer.commands.at(-1)).toEqual({
      type: "rich-text",
      id: editor.id,
      action: { type: "apply-change", change },
    });
  }
});

test("a history owner answers for the steps, and Undo ends when it is done", async () => {
  const renderer = new RecordingRenderer();
  const editor = new RichTextEditor("word-processor").setHtml("<p>shared</p>");
  widgetKernel(editor).mount(renderer, "page");
  const did: string[] = [];
  editor.historyOwner({
    history: () => ({ undo: [{ id: 1, label: "Bold" }], redo: [] }),
    act: async (action, step) => {
      await Promise.resolve();
      did.push(`${action} ${String(step?.id)}`);
    },
    onChange: () => {},
  });
  expect(widgetKernel(editor).state.control.undoExecutor).toBe("program");
  expect(widgetKernel(editor).state.interactions.richTextHistory).toBe(true);
  expect(editor.history()?.undo).toEqual([{ id: 1, label: "Bold" }]);

  renderer.commandResults.push({
    type: "rich-text",
    result: { type: "string-task", value: Promise.resolve("<p>before</p>") },
  });
  const action = editor.historyAction("undo");
  // The host hands it on before it answers.
  const step = { id: 1, label: "Bold" };
  renderer.mounts[0]?.events({ type: "rich-text-history", id: editor.id, action: "undo", step });
  expect(await action).toBe("<p>shared</p>");
  expect(did).toEqual(["undo 1"]);
  expect(renderer.commands).toContainEqual({
    type: "rich-text",
    id: editor.id,
    action: { type: "reveal-caret" },
  });

  editor.historyOwner(null);
  expect(widgetKernel(editor).state.control.undoExecutor).toBe("editor");
  renderer.commandResults.push({
    type: "rich-text",
    result: { type: "history", value: { undo: [], redo: [] } },
  });
  expect(editor.history()?.undo).toEqual([]);
});

test("editability can be configured before the editor is mounted", () => {
  const editor = new RichTextEditor("word-processor");
  editor.setEditable(false);
  expect(widgetKernel(editor).state.control.readOnly).toBe(true);
  editor.setEditable(true);
  expect(widgetKernel(editor).state.control.readOnly).toBe(false);
});

// The Paste command (a menu row, the palette) asks the program's paste policy
// (`onPaste`) the same question the paste key does, with the clipboard's text.
async function pasteCommand(
  clipboardText: string | null,
  policy: Parameters<RichTextEditor["onPaste"]>[0] | null,
  clipboardHtml?: string,
) {
  const unbind = bindClipboardHost({
    readText: () => fixturePromise(() => clipboardText),
    ...(clipboardHtml === undefined
      ? {}
      : {
          readRich: () =>
            fixturePromise(() =>
              clipboardText === null ? null : { text: clipboardText, html: clipboardHtml },
            ),
        }),
    writeText: () => fixturePromise(() => true),
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
  });
  try {
    const renderer = new RecordingRenderer();
    const editor = new RichTextEditor("word-processor");
    if (policy) editor.onPaste(policy);
    widgetKernel(editor).mount(renderer, "page");
    // The edit selection the renderer last reported, then the live one.
    renderer.emit({
      type: "rich-text-selection",
      id: editor.id,
      selection: { from: 2, to: 4, direction: "forward" },
    } as never);
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "selection", value: { from: 2, to: 4, direction: "forward" } },
    });
    for (let i = 0; i < 2; i++) {
      renderer.commandResults.push({
        type: "rich-text",
        result: { type: "string", value: "stable" },
      });
    }
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "selection", value: { from: 2, to: 4, direction: "forward" } },
    });
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "string-task", value: Promise.resolve("receipt") },
    });
    runEditOperation(editor, "paste");
    await new Promise((resolve) => setTimeout(resolve, 0));
    return renderer.commands.flatMap((command) =>
      command.type === "rich-text" && command.action.type === "paste-text"
        ? [command.action.text]
        : [],
    );
  } finally {
    unbind();
  }
}

// Page's menu Paste dropped the formatting a menu Copy had just written: the
// command read the clipboard's text only, where the paste key reads text/html
// too. It now hands the renderer both, and the renderer pastes the html.
async function richPasteActions(
  text: string,
  html: string,
  policy: Parameters<RichTextEditor["onPaste"]>[0] | null = null,
) {
  const unbind = bindClipboardHost({
    readText: () => fixturePromise(() => text),
    readRich: () => fixturePromise(() => ({ text, html })),
    writeText: () => fixturePromise(() => true),
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
  });
  try {
    const renderer = new RecordingRenderer();
    const editor = new RichTextEditor("word-processor");
    if (policy) editor.onPaste(policy);
    widgetKernel(editor).mount(renderer, "page");
    renderer.emit({
      type: "rich-text-selection",
      id: editor.id,
      selection: { from: 2, to: 4, direction: "forward" },
    } as never);
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "selection", value: { from: 2, to: 4, direction: "forward" } },
    });
    for (let i = 0; i < 2; i++) {
      renderer.commandResults.push({
        type: "rich-text",
        result: { type: "string", value: "stable" },
      });
    }
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "selection", value: { from: 2, to: 4, direction: "forward" } },
    });
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "string-task", value: Promise.resolve("receipt") },
    });
    runEditOperation(editor, "paste");
    await new Promise((resolve) => setTimeout(resolve, 0));
    return renderer.commands.flatMap((command) =>
      command.type === "rich-text" && command.action.type === "paste-text" ? [command.action] : [],
    );
  } finally {
    unbind();
  }
}

test("Paste as a command pastes the clipboard's rich form, as the paste key does", async () => {
  const seen: unknown[] = [];
  expect(await richPasteActions("beta", "<b>beta</b>", (sample) => void seen.push(sample))).toEqual(
    [{ type: "paste-text", range: { from: 2, to: 4 }, text: "beta", html: "<b>beta</b>" }],
  );
  // The program's paste policy sees the rich form too.
  expect(seen).toEqual([{ text: "beta", html: "<b>beta</b>", shift: false, command: true }]);
  // A policy that answers with text pastes text: the html is dropped.
  expect(await richPasteActions("beta", "<b>beta</b>", () => ({ insertText: "BETA" }))).toEqual([
    { type: "paste-text", range: { from: 2, to: 4 }, text: "BETA", html: "" },
  ]);
  // One that answers with html pastes that html.
  expect(await richPasteActions("beta", "<b>beta</b>", () => ({ insertHtml: "<i>b</i>" }))).toEqual(
    [{ type: "paste-text", range: { from: 2, to: 4 }, text: "beta", html: "<i>b</i>" }],
  );
});

test("Paste as a command pastes the clipboard text when the program has no policy", async () => {
  expect(await pasteCommand("hello", null)).toEqual(["hello"]);
});

test("Paste as a command asks the paste policy, which can replace or refuse the text", async () => {
  const seen: unknown[] = [];
  expect(
    await pasteCommand("link", (sample) => {
      seen.push(sample);
      return { insertText: "yore://converted" };
    }),
  ).toEqual(["yore://converted"]);
  expect(seen).toEqual([{ text: "link", html: "", shift: false, command: true }]);
  expect(await pasteCommand("x", () => "cancel")).toEqual([]);
  // An empty clipboard still reaches the policy, which can explain itself.
  const empty: unknown[] = [];
  expect(await pasteCommand(null, (sample) => void empty.push(sample.text))).toEqual([]);
  expect(empty).toEqual([""]);
});

// Cut and Paste run as commands (a context-menu row, the palette). Paste
// reports the edit as input, so the program records and saves it as it does
// the keys' edits (its row was never saved). Copy and Cut take the renderer's
// own clipboard path, as the keys do.
async function editCommand(operation: "copy" | "cut" | "paste") {
  const written: string[] = [];
  const unbind = bindClipboardHost({
    readText: () => fixturePromise(() => "pasted"),
    writeText: (text) => {
      return fixturePromise(() => {
        written.push(text);
        return true;
      });
    },
    readImage: () => fixturePromise(() => null),
    writeImage: () => fixturePromise(() => false),
  });
  try {
    const renderer = new RecordingRenderer();
    const editor = new RichTextEditor("word-processor");
    const inputs: unknown[] = [];
    editor.onInput((sample) => inputs.push(sample));
    widgetKernel(editor).mount(renderer, "page");
    renderer.emit({
      type: "rich-text-selection",
      id: editor.id,
      selection: { from: 2, to: 4, direction: "forward" },
    } as never);
    renderer.commandResults.push({
      type: "rich-text",
      result: { type: "selection", value: { from: 2, to: 4, direction: "forward" } },
    });
    if (operation === "paste") {
      renderer.commandResults.push({
        type: "rich-text",
        result: { type: "string", value: "stable" },
      });
      renderer.commandResults.push({
        type: "rich-text",
        result: { type: "string", value: "stable" },
      });
      renderer.commandResults.push({
        type: "rich-text",
        result: { type: "selection", value: { from: 2, to: 4, direction: "forward" } },
      });
      renderer.commandResults.push({
        type: "rich-text",
        result: { type: "string-task", value: Promise.resolve("receipt") },
      });
    }
    runEditOperation(editor, operation);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const actions = renderer.commands.flatMap((command) =>
      command.type === "rich-text" ? [command.action] : [],
    );
    return { written, inputs, actions };
  } finally {
    unbind();
  }
}

// Page's menu and palette Cut and Copy wrote `selectedText()` as plain text,
// where the keys (and the renderer's format("copy")) write text/plain AND
// text/html. The widget cannot see the clipboard formats (the renderer owns
// them, and builds the html from the formatted selection), so the guard is the
// route: the command asks the renderer to copy or cut, and writes nothing of
// its own.
test("Copy as a command takes the renderer's rich clipboard path, not a plain write", async () => {
  const { written, inputs, actions } = await editCommand("copy");
  expect(actions).toContainEqual({ type: "format", command: "copy" });
  expect(actions.some((action) => action.type === "read-selected-text")).toBe(false);
  expect(written).toEqual([]);
  expect(inputs).toEqual([]);
});

test("Cut as a command takes the renderer's rich clipboard path, which removes the selection", async () => {
  const { written, inputs, actions } = await editCommand("cut");
  expect(actions).toContainEqual({ type: "format", command: "cut" });
  expect(actions.some((action) => action.type === "read-selected-text")).toBe(false);
  // The renderer deletes the range and reports `deleteByCut` itself.
  expect(actions.some((action) => action.type.startsWith("replace-range"))).toBe(false);
  expect(written).toEqual([]);
  expect(inputs).toEqual([]);
});

test("Paste as a command reports the pasted text as input", async () => {
  const { inputs } = await editCommand("paste");
  expect(inputs).toEqual([{ inputType: "insertFromPaste", data: "pasted", composing: false }]);
});
