import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent, WidgetId } from "../../sdk/platform/renderer/types.ts";
import { Menu, Window } from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { buildTextView } from "./view.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => {
    mounted.unmount();
  });
  windowSystem(root).reveal(false);
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function press(id: WidgetId): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 10,
    clientY: 10,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
}

test("Text retains its editor, sandboxed preview, status, and collaboration chrome", () => {
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const view = buildTextView(recordingWindow(renderer), {
    initialDoc: "hello",
    language: "markdown",
    readOnly: false,
    wordWrap: signal(false),
    voiceMenu: new Menu(),
    speaking: () => false,
    onWordWrapToggle: () => calls.push("wrap"),
    onSpeakToggle: () => calls.push("speak"),
    onShare: () => calls.push("share-command"),
    onChange: (value) => calls.push(`change:${value}`),
    onUserEdit: () => calls.push("user-edit"),
    onSelectionChange: ({ line, col }) => calls.push(`selection:${String(line)}:${String(col)}`),
    onPreviewToggle: () => calls.push("preview"),
    onShareStatusClick: () => calls.push("share"),
  });

  expect(renderer.mounts).toHaveLength(1);
  const nodes = descendants(view.handle.root);
  const editor = nodes.find((node) => node.kind === "code-editor");
  expect(nodes.some((node) => node.kind === "web-view")).toBe(false);
  expect(editor?.state.content.codeEditor).toEqual({
    document: "hello",
    // One document written by the program, none by the user.
    documentWrites: 1,
    language: "markdown",
    readOnly: false,
    lineNumbers: false,
    // Word Wrap is off until the user turns it on (Text's titlebar menu).
    wrap: false,
    completions: null,
    contextCompletions: null,
    diagnostics: [],
    separators: [],
    // Text never debugs: no breakpoint gutter, no execution line.
    breakpoints: null,
    breakpointWrites: 0,
    // …and has no tests: no run gutter.
    testMarks: null,
    executionLine: null,
    dataTips: false,
    dataTip: null,
    // …and never folds: no fold gutter.
    foldRanges: null,
    // No language service: no signature help, no symbol highlights.
    signatureHelp: null,
    highlights: [],
    // …no semantic colouring and no inlay hints…
    semanticTokens: [],
    inlayHints: [],
    // …and no code actions: no lightbulb gutter.
    codeActions: null,
    commandLine: false,
    transparentBackground: false,
    placeholder: null,
    collaboration: null,
  });
  view.handle.setPreview({ kind: "html", html: "<p>hello</p>" });
  view.handle.setPreviewVisible(true);
  view.handle.setPreviewVisible(false);
  view.handle.setPreviewNotice("Markdown preview is off because this file is large.");
  expect(
    descendants(view.handle.root).some((node) =>
      node.state.content.text?.includes("Markdown preview is off"),
    ),
  ).toBe(true);
  view.handle.setPreviewNotice(null);
  view.handle.setPreviewVisible(true);
  const preview = descendants(view.handle.root).find((node) => node.kind === "web-view");
  // No scripts; its links are heard, so none is followed in the preview.
  expect(preview?.state.content.webSandbox).toEqual({ sameOrigin: true });
  view.handle.setPreviewVisible(true);
  view.handle.setPreviewToggleVisible(true);
  view.handle.setStatus({ line: 2, col: 3, words: 1, chars: 5 });
  view.handle.setShareStatus({ state: "connected", memberCount: 2 });
  // The page, under a policy that keeps its scripts and foreign pictures out.
  const policy = '<meta http-equiv="Content-Security-Policy" content="script-src \'none\';';
  expect(preview?.state.content.webDocument?.startsWith(policy)).toBe(true);
  expect(preview?.state.content.webDocument?.endsWith("><p>hello</p>")).toBe(true);
  expect(nodes.some((node) => node.state.content.text === "Line 2, Col 3")).toBe(true);

  view.handle.setPreview({
    kind: "md",
    source: "# Markdown preview",
  });
  expect(descendants(view.handle.root).some((node) => node.kind === "web-view")).toBe(false);
  expect(
    descendants(view.handle.root).some((node) => node.state.content.text === "Markdown preview"),
  ).toBe(true);
  view.handle.setPreview({ kind: "html", html: "<p>Back to HTML</p>" });
  const back = descendants(view.handle.root).find((node) => node.kind === "web-view");
  expect(back?.state.content.webDocument?.startsWith(policy)).toBe(true);
  expect(back?.state.content.webDocument?.endsWith("><p>Back to HTML</p>")).toBe(true);

  renderer.emit({
    type: "code-editor-change",
    id: requiredFixtureValue(
      editor,
      "Text retains its editor, sandboxed preview, status, and collaboration chrome requires editor",
    ).id,
    document: "hello!",
    userEdit: true,
  });
  renderer.emit({
    type: "code-editor-selection",
    id: requiredFixtureValue(
      editor,
      "Text retains its editor, sandboxed preview, status, and collaboration chrome requires editor",
    ).id,
    selection: { line: 2, col: 4 },
  });
  // The statusbar's eye is the Preview command's button.
  expect(
    descendants(view.handle.root).some((node) => node.state.content.tooltip === "Hide preview"),
  ).toBe(true);
  expect(view.handle.root.command("text.preview")?.run()).toBe(true);
  const share = nodes.find((node) =>
    node.childNodes.some((child) => child.state.content.icon === "handshake"),
  );
  renderer.emit(
    press(
      requiredFixtureValue(
        share,
        "Text retains its editor, sandboxed preview, status, and collaboration chrome requires share",
      ).id,
    ),
  );
  expect(calls).toEqual(["change:hello!", "user-edit", "selection:2:4", "preview", "share"]);

  view.dispose();
  // A view is one content generation of its window: dispose empties the window
  // and leaves the frame mounted for the next generation (see mountView).
  expect(view.handle.root.lifecycle).toBe("mounted");
  expect(view.handle.root.childNodes).toHaveLength(0);
});
