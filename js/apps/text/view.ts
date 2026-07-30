// Text body view — the toolkit widgets for ONE text window's content: the
// read-only / session banner, the CodeMirror editor split against a live
// markdown/html preview, and the yore-statusbar (line/col + word/char counts, a
// preview-toggle eye, and the collab share-status chip). Everything ELSE about
// a Text window (file load/save, document-window chrome, collab session, peer
// windows, followById) is lifecycle driven by index.ts over this file's small
// imperative handle. Pure filename→kind / counting logic lives in text-model.ts.
//
// Zero app CSS: every rule is a fluent style on a toolkit widget resolved to
// inline style; colors come from the token helpers so dark mode flips for free.

import {
  Window,
  Box,
  Label,
  GhostButton,
  Glyph,
  StatusBar,
  Spacer,
  SplitView,
  CodeEditor,
  ContentFrame,
  ShareStatus,
  signal,
  computed,
  fg,
  type CodeEditorSelection,
  type ShareStatusInfo,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import {
  SPLIT_KEY,
  SPLIT_MIN,
  SPLIT_MAX,
  SPLIT_DEFAULT,
  lineColLabel,
  wordsLabel,
  charsLabel,
  type StatusCounts,
} from "./text-model.ts";

export interface TextViewOpts {
  initialDoc: string;
  language: string | null;
  readOnly: boolean;
  onChange: (value: string) => void;
  onUserEdit: () => void;
  onSelectionChange: (sel: CodeEditorSelection) => void;
  onPreviewToggle: () => void;
  /** The share-status chip was clicked (toggles the share-info dialog). */
  onShareStatusClick: () => void;
}

export interface TextViewHandle {
  root: Window;
  editor: CodeEditor;
  /** Update the three statusbar counters. */
  setStatus(counts: StatusCounts): void;
  /** Set the preview iframe's rendered HTML. */
  setPreviewHtml(html: string): void;
  /** Show/hide the preview pane (and its divider). */
  setPreviewVisible(visible: boolean): void;
  /** Show/hide the preview-toggle eye (only previewable files show it). */
  setPreviewToggleVisible(visible: boolean): void;
  /** Reflect the toggle's on/off state (aria-pressed + emphasis). */
  setPreviewToggleActive(active: boolean): void;
  /** null hides the banner; a string shows it with that message. */
  setBanner(text: string | null): void;
  /** Show the collab chip for the given session status. */
  setShareStatus(info: ShareStatusInfo): void;
  /** Hide the collab chip. */
  clearShareStatus(): void;
  dispose(): void;
}

export function buildTextView(chrome: WindowChrome, opts: TextViewOpts): TextViewHandle {
  const bannerText = signal<string | null>(null);
  const previewVisible = signal(false);
  const previewToggleVisible = signal(false);
  const previewToggleActive = signal(true);

  // Read-only / shared-session banner. Single owner: bannerText null hides it.
  const banner = new Box()
    .flexNone()
    .padX(10)
    .padY(4)
    .bg(fg(0.06))
    .borderBottom(fg(0.2))
    .size(13)
    .lineHeight(1.3)
    .bindText(computed(() => bannerText.get() ?? ""))
    .bindHidden(computed(() => bannerText.get() == null));

  const editor = new CodeEditor()
    .doc(opts.initialDoc)
    .language(opts.language)
    .readOnly(opts.readOnly)
    .onChange(opts.onChange)
    .onUserEdit(opts.onUserEdit)
    .onSelectionChange(opts.onSelectionChange);

  // Sandboxed preview: the empty sandbox neutralizes an .html file's <script>
  // so it can't run against the app; srcdoc is driven by setPreviewHtml.
  const previewFrame = new ContentFrame()
    .sandbox("")
    .grow()
    .minW(0)
    .h("100%")
    .bg("var(--bg-window)");

  const split = new SplitView(editor, previewFrame, {
    mode: "ratio",
    persistKey: SPLIT_KEY,
    min: SPLIT_MIN,
    max: SPLIT_MAX,
    defaultRatio: SPLIT_DEFAULT,
  })
    .grow()
    .minH(0)
    .bindShowB(previewVisible);

  // ── Statusbar ─────────────────────────────────────────────────────────
  const lineCol = new Label().text("Line 1, Col 1").tabularNums();
  const words = new Label().text("0 words");
  const chars = new Label().text("0 chars").tabularNums();
  const sep = () => new Label().text("·").color(fg(0.45)).padX(2);

  const previewToggle = new GhostButton()
    .child(new Glyph("px-eye"))
    .tooltip("Hide preview")
    .onClick(() => opts.onPreviewToggle())
    .bindHidden(computed(() => !previewToggleVisible.get()))
    .bindAttr(
      "aria-pressed",
      computed(() => (previewToggleActive.get() ? "true" : "false")),
    )
    .bindStyle(
      "opacity",
      computed(() => (previewToggleActive.get() ? "1" : "0.5")),
    );

  const shareStatus = new ShareStatus().mL(10).onClick(() => opts.onShareStatusClick());

  const statusbar = new StatusBar()
    .items("center")
    .child(lineCol)
    .child(sep())
    .child(words)
    .child(sep())
    .child(chars)
    .child(new Spacer())
    .child(previewToggle)
    .child(shareStatus);

  const root = new Window(chrome)
    .flexCol()
    .boxBorder()
    .fill()
    .bg("var(--bg-window)")
    .child(banner)
    .child(split)
    .child(statusbar);

  return {
    root,
    editor,
    setStatus: (c) => {
      lineCol.text(lineColLabel(c));
      words.text(wordsLabel(c));
      chars.text(charsLabel(c));
    },
    setPreviewHtml: (html) => {
      previewFrame.srcdoc(html);
    },
    setPreviewVisible: (v) => previewVisible.set(v),
    setPreviewToggleVisible: (v) => previewToggleVisible.set(v),
    setPreviewToggleActive: (v) => {
      previewToggleActive.set(v);
      previewToggle.tooltip(v ? "Hide preview" : "Show preview");
    },
    setBanner: (text) => bannerText.set(text),
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
    dispose: () => root.dispose(),
  };
}
