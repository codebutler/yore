// Text body view — the toolkit widgets for ONE text window's content: the
// read-only / session banner, the CodeMirror editor split against a live
// markdown/html preview, and the yore-statusbar (line/col + word/char counts, a
// preview-toggle eye, and the collab share-status chip). Everything ELSE about
// a Text window (file load/save, document-window window, collab session, peer
// windows, followById) is lifecycle driven by index.ts over this file's small
// imperative handle. Pure filename→kind / counting logic lives in text-model.ts.
//
// Zero app CSS: every rule is a fluent style on a toolkit widget resolved to
// inline style; colors come from the token helpers so dark mode flips for free.

import {
  Box,
  Icon,
  StatusBar,
  Spacer,
  SplitView,
  CodeEditor,
  WebView,
  MarkdownView,
  markdownDocument,
  ShareStatus,
  foregroundColor as fg,
  windowColor as bgWindow,
  type CodeEditorLanguage,
  type CodeEditorSelection,
  type ShareStatusInfo,
  Text,
  Button,
  Notice,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView } from "../../sdk/gui/view.ts";
import {
  SPLIT_KEY,
  SPLIT_MIN,
  SPLIT_MAX,
  SPLIT_DEFAULT,
  lineColLabel,
  wordsLabel,
  charsLabel,
  type StatusCounts,
  type TextPreview,
} from "./text-model.ts";

export interface TextViewOpts {
  initialDoc: string;
  language: CodeEditorLanguage;
  readOnly: boolean;
  /** Soft-wrap long lines (Word Wrap); off, they scroll horizontally. */
  wrap: boolean;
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
  /** Set the semantic Markdown document or sandboxed HTML preview. */
  setPreview(preview: TextPreview): void;
  /** Show/hide the preview pane (and its divider). */
  setPreviewVisible(visible: boolean): void;
  /** Show/hide the preview-toggle eye (only previewable files show it). */
  setPreviewToggleVisible(visible: boolean): void;
  /** Reflect the toggle's on/off state (aria-pressed + emphasis). */
  setPreviewToggleActive(active: boolean): void;
  /** null hides the banner; a string shows it with that message. */
  setBanner(text: string | null): void;
  setPreviewNotice(text: string | null): void;
  /** Show the collab chip for the given session status. */
  setShareStatus(info: ShareStatusInfo): void;
  /** Hide the collab chip. */
  clearShareStatus(): void;
  dispose(): void;
}

function textView(window: Window, opts: TextViewOpts): Omit<TextViewHandle, "dispose"> {
  const bannerText = signal<string | null>(null);
  const previewNoticeText = signal<string | null>(null);
  const previewVisible = signal(false);
  const previewToggleVisible = signal(false);
  const previewToggleActive = signal(true);

  // Read-only / shared-session banner. Single owner: bannerText null hides it.
  const banner = new Box()
    .flexNone()
    .padX(10)
    .padY(4)
    .background(fg(0.06))
    .borderBottom(fg(0.2))
    .size(13)
    .lineHeight(1.3)
    .bindText(computed(() => bannerText.get() ?? ""))
    .bindHidden(computed(() => bannerText.get() == null));
  const previewNotice = new Notice()
    .flexNone()
    .padX(10)
    .padY(6)
    .size(13)
    .lineHeight(1.3)
    .bindText(computed(() => previewNoticeText.get() ?? ""))
    .bindHidden(computed(() => previewNoticeText.get() == null));

  const editor = new CodeEditor()
    .doc(opts.initialDoc)
    .language(opts.language)
    .readOnly(opts.readOnly)
    .lineWrap(opts.wrap)
    .onChange(opts.onChange)
    .onUserEdit(opts.onUserEdit)
    .onSelectionChange(opts.onSelectionChange);

  const previewPane = new Box().flexCol().grow().minW(0).minH(0);
  let preview: TextPreview | null = null;
  let markdown: MarkdownView | null = null;
  let frame: WebView | null = null;
  const realizePreview = () => {
    if (!preview) return;
    if (preview.kind === "md") {
      if (!markdown) {
        for (const child of previewPane.childNodes.slice()) child.dispose();
        frame = null;
        markdown = new MarkdownView();
        const scroller = new Box().grow().minH(0).scrollY();
        markdown.virtualizeIn(scroller);
        previewPane.replaceChildren([scroller.child(markdown)]);
      }
      markdown.document(markdownDocument(preview.source));
    } else {
      if (!frame) {
        for (const child of previewPane.childNodes.slice()) child.dispose();
        markdown = null;
        frame = new WebView().sandbox({}).grow().minW(0).background(bgWindow());
        previewPane.replaceChildren([frame]);
      }
      frame.document(preview.html);
    }
  };

  const split = new SplitView(editor, previewPane, {
    mode: "ratio",
    persistKey: SPLIT_KEY,
    min: SPLIT_MIN,
    max: SPLIT_MAX,
    defaultRatio: SPLIT_DEFAULT,
  }).bindShowB(previewVisible);

  // ── Statusbar ─────────────────────────────────────────────────────────
  const lineCol = new Text().text("Line 1, Col 1").tabularNums();
  const words = new Text().text("0 words");
  const chars = new Text().text("0 chars").tabularNums();
  const sep = () => new Text().text("·").foreground(fg(0.45)).padX(2);

  const previewToggle = new Button()
    .look("ghost")
    .child(new Icon("eye").w(14).h(14))
    .tooltip("Hide preview")
    .onClick(() => opts.onPreviewToggle())
    .bindHidden(computed(() => !previewToggleVisible.get()))
    .bindPressed(previewToggleActive)
    .bindOpacity(computed(() => (previewToggleActive.get() ? 1 : 0.5)));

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

  window.flexCol().fill().background(bgWindow());
  const root = window.child(banner).child(previewNotice).child(split).child(statusbar);

  return {
    root,
    editor,
    setStatus: (c) => {
      lineCol.text(lineColLabel(c));
      words.text(wordsLabel(c));
      chars.text(charsLabel(c));
    },
    setPreview: (value) => {
      preview = value;
      if (previewVisible.get()) realizePreview();
    },
    setPreviewVisible: (v) => {
      if (v) realizePreview();
      previewVisible.set(v);
    },
    setPreviewToggleVisible: (v) => previewToggleVisible.set(v),
    setPreviewToggleActive: (v) => {
      previewToggleActive.set(v);
      previewToggle.tooltip(v ? "Hide preview" : "Show preview");
    },
    setBanner: (text) => bannerText.set(text),
    setPreviewNotice: (text) => previewNoticeText.set(text),
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}

export function buildTextView(window: Window, opts: TextViewOpts): TextViewHandle {
  return mountView(window, (cx) => textView(cx.window, opts));
}
