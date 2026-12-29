// Text body view — the toolkit widgets for ONE text window's content: the
// read-only / session banner, the CodeMirror editor split against a live
// markdown/html preview, and the yore-statusbar (line/col + word/char counts and
// the collab share-status chip). The window's commands (Preview, Word Wrap,
// Voice, Speak, YoreLink), its title list and its (empty by default) toolbar
// are declared here too; the statusbar's eye is the Preview command's button,
// shown only for a file that can be previewed. Everything ELSE about
// a Text window (file load/save, document-window window, collab session, peer
// windows, followById) is lifecycle driven by index.ts over this file's small
// imperative handle. Pure filename→kind / counting logic lives in text-model.ts.
//
// Zero app CSS: every rule is a fluent style on a toolkit widget resolved to
// inline style; colors come from the token helpers so dark mode flips for free.

import {
  Box,
  StatusBar,
  Spacer,
  SplitView,
  CodeEditor,
  WebView,
  MarkdownView,
  markdownDocument,
  ShareStatus,
  type Menu,
  foregroundColor as fg,
  windowColor as bgWindow,
  type CodeEditorLanguage,
  type CodeEditorSelection,
  type ShareStatusInfo,
  Text,
  Notice,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { signal, computed, effect, type ReadSignal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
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
  wordWrap: ReadSignal<boolean>;
  /** The Speech ▸ Voice submenu: a menu that fills itself as it opens. */
  voiceMenu: Menu;
  /** Whether this window's document is being read aloud. The view follows it
   *  (it reads signals when called). */
  speaking: () => boolean;
  onChange: (value: string) => void;
  onUserEdit: () => void;
  onSelectionChange: (sel: CodeEditorSelection) => void;
  onPreviewToggle: () => void;
  onWordWrapToggle: () => void;
  /** Speak the document, or stop speaking it. */
  onSpeakToggle: () => void;
  /** Start sharing the document over YoreLink, or stop; absent where the
   *  window cannot share (a joining peer's). */
  onShare?: (() => void) | (() => Promise<void> | undefined);
  /** The share-status chip was clicked (toggles the share-info dialog). */
  onShareStatusClick: (() => void) | (() => Promise<void> | undefined);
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
  /** Whether this document is being shared (the YoreLink row's label). */
  setSharing(on: boolean): void;
  /** null hides the preview notice; a string shows it. */
  setPreviewNotice(text: string | null): void;
  /** Show the collab chip for the given session status. */
  setShareStatus(info: ShareStatusInfo): void;
  /** Hide the collab chip. */
  clearShareStatus(): void;
}

function textView(window: Window, opts: TextViewOpts): TextViewHandle {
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
    .onChange(opts.onChange)
    .onUserEdit(opts.onUserEdit)
    .onSelectionChange(opts.onSelectionChange);
  effect(() => void editor.lineWrap(opts.wordWrap.get()));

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
        previewPane.replaceChildren([markdown.pictureBar(), scroller.child(markdown)]);
      }
      markdown.document(markdownDocument(preview.source));
    } else {
      if (!frame) {
        for (const child of previewPane.childNodes.slice()) child.dispose();
        markdown = null;
        // No scripts; the desktop's origin, so that a pressed link is heard and
        // opens as one in a Markdown preview does.
        frame = new WebView().sandbox({ sameOrigin: true }).grow().minW(0).background(bgWindow());
        previewPane.replaceChildren([frame.pictureBar(), frame]);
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

  const shareStatus = new ShareStatus().mL(10).onClick(() => opts.onShareStatusClick());

  const statusbar = new StatusBar()
    .items("center")
    .child(lineCol)
    .child(sep())
    .child(words)
    .child(sep())
    .child(chars)
    .child(new Spacer());

  // ── Commands ──────────────────────────────────────────────────────────
  // What the titlebar menu's rows and the statusbar's eye used to be: each is
  // a command the title palette lists (the title list below) and a customized
  // toolbar can show.
  const sharing = signal(false);
  const speaking = computed(() => opts.speaking());
  // A file that cannot be previewed has no preview to be on: the row is
  // greyed out and unchecked, not a disabled ✓.
  const previewOn = computed(() => previewToggleVisible.get() && previewToggleActive.get());
  const previewCommand = new Command("text.preview", "Preview")
    .icon("eye")
    .group("View")
    .bindEnabled(previewToggleVisible)
    .bindChecked(previewOn)
    .onRun(() => {
      opts.onPreviewToggle();
    });
  effect(() => void previewCommand.tooltip(previewOn.get() ? "Hide preview" : "Show preview"));
  const wordWrapCommand = new Command("text.word-wrap", "Word Wrap")
    .group("View")
    .bindChecked(opts.wordWrap)
    .onRun(() => {
      opts.onWordWrapToggle();
    });
  const voiceCommand = new Command("text.voice", "Voice").group("Speech").submenu(opts.voiceMenu);
  const speakCommand = new Command("text.speak", "Speak").group("Speech").onRun(() => {
    opts.onSpeakToggle();
  });
  effect(() => void speakCommand.label(speaking.get() ? "Stop Speaking" : "Speak"));
  // A joining peer's window has no YoreLink command: it leaves by closing.
  const onShare = opts.onShare;
  const shareCommand = onShare
    ? new Command("text.share", "YoreLink…")
        .icon("handshake")
        .group("Share")
        .onRun(() => onShare())
    : null;
  if (shareCommand)
    effect(() => void shareCommand.label(sharing.get() ? "Stop YoreLink" : "YoreLink…"));
  for (const command of [
    previewCommand,
    wordWrapCommand,
    voiceCommand,
    speakCommand,
    ...(shareCommand ? [shareCommand] : []),
  ])
    window.addCommand(command);
  // The rows the titlebar menu appended, in the order it showed them.
  window.titleCommands([
    "text.word-wrap",
    "separator",
    "text.speak",
    "text.voice",
    ...(shareCommand ? ["separator", "text.share"] : []),
  ]);
  // No buttons by default: the user may add any command with Customize
  // Toolbar…. The eye stays in the statusbar, as Text's own content, while
  // the file can be previewed.
  window.toolbar([], { id: "main" });
  statusbar
    .child(previewCommand.toolButton().bindHidden(computed(() => !previewToggleVisible.get())))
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
    setPreviewToggleVisible: (v) => {
      previewToggleVisible.set(v);
    },
    setPreviewToggleActive: (v) => {
      previewToggleActive.set(v);
    },
    setBanner: (text) => {
      bannerText.set(text);
    },
    setSharing: (on) => {
      sharing.set(on);
    },
    setPreviewNotice: (text) => {
      previewNoticeText.set(text);
    },
    setShareStatus: (info) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}

export function buildTextView(window: Window, opts: TextViewOpts): MountedView<TextViewHandle> {
  return mountView(window, (cx) => textView(cx.window, opts));
}
