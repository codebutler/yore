// Page body view — the toolkit chrome for ONE page window: the read-only
// banner, two format yore-toolbars (block/font/size selects + execCommand icon
// buttons + a color slot), the contenteditable editor host, and the
// yore-statusbar (word/char/reading-time counts, path, collab chip). The editor
// itself + all execCommand/Range/sanitize/print/link/fancytext/clipart/find/
// float logic live in page-window.ts (the DOM driver), which builds the
// `.write-editor` into the editor host and adopts the rich-text content sheet.
// The color picker is a known toolkit gap (`<input type=color>`), so the driver
// owns it inside the `.hostEl()` color slot. Zero app CSS in the view: fluent
// widget styles; the editor's content styling is the driver's adopted sheet.

import {
  Window,
  Box,
  Label,
  Toolbar,
  ToolButton,
  ToolbarSeparator,
  Spacer,
  Select,
  StatusBar,
  ShareStatus,
  signal,
  computed,
  accent,
  fg,
  type ShareStatusInfo,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

// execCommand buttons: [command, glyph, tooltip]. Split into the two toolbar
// rows exactly as the classic template had them.
const FORMAT_CMDS: Array<[string, string, string]> = [
  ["bold", "bold-solid", "Bold"],
  ["italic", "italics-solid", "Italic"],
  ["underline", "underline-solid", "Underline"],
  ["strikeThrough", "strike-solid", "Strikethrough"],
  ["subscript", "chevron-down", "Subscript"],
  ["superscript", "chevron-up", "Superscript"],
];
const PARA_CMDS: Array<[string, string, string]> = [
  ["justifyLeft", "text-align-left", "Align left"],
  ["justifyCenter", "text-align-center", "Align center"],
  ["justifyRight", "text-align-right", "Align right"],
];
const LIST_CMDS: Array<[string, string, string]> = [
  ["insertUnorderedList", "bulletlist", "Bulleted list"],
  ["insertOrderedList", "numbered-list", "Numbered list"],
  ["outdent", "outdent", "Decrease indent"],
  ["indent", "indent", "Increase indent"],
];

const BLOCK_OPTS = [
  { value: "P", label: "Paragraph" },
  { value: "H1", label: "Heading 1" },
  { value: "H2", label: "Heading 2" },
  { value: "H3", label: "Heading 3" },
  { value: "BLOCKQUOTE", label: "Quote" },
  { value: "PRE", label: "Code" },
];
const FONT_OPTS = [
  {
    value: "Times New Roman",
    label: "Times New Roman",
    style: "font-family: 'Times New Roman', serif;",
  },
  { value: "Arial", label: "Arial", style: "font-family: Arial, sans-serif;" },
  { value: "Courier New", label: "Courier New", style: "font-family: 'Courier New', monospace;" },
  {
    value: "Comic Sans MS",
    label: "Comic Sans MS",
    style: "font-family: 'Comic Sans MS', cursive;",
  },
  { value: "Impact", label: "Impact", style: "font-family: Impact, sans-serif;" },
  { value: "Georgia", label: "Georgia", style: "font-family: Georgia, serif;" },
];
const SIZE_OPTS = [
  { value: "2", label: "8" },
  { value: "3", label: "12" },
  { value: "4", label: "14" },
  { value: "5", label: "18" },
  { value: "6", label: "24" },
  { value: "7", label: "36" },
];

export interface PageViewOpts {
  onCmd: (cmd: string) => void;
  onBlockStyle: (value: string) => void;
  onFontFamily: (value: string) => void;
  onFontSize: (value: string) => void;
  onLink: () => void;
  onFancyText: () => void;
  onClipart: () => void;
  onFind: () => void;
  onPrint: () => void;
  onShareStatusClick: () => void;
}

export interface PageStatus {
  words: number;
  chars: number;
  readTime: string;
  path: string;
}

export interface PageViewHandle {
  root: Window;
  /** Hand the editor host element to the driver (it builds `.write-editor`
   *  inside + adopts the content sheet). find/float insert siblings here. */
  withEditorHost(fn: (el: unknown) => void): void;
  /** Hand the color-slot element to the driver (it owns `<input type=color>`). */
  withColorHost(fn: (el: unknown) => void): void;
  /** Reflect the caret's active execCommand states (bold/italic/…). */
  setActiveCmds(active: ReadonlySet<string>): void;
  /** Reflect the caret's current block style in the block Select. */
  setBlockStyle(value: string): void;
  setStatus(status: PageStatus): void;
  /** null hides the read-only banner; a string shows it. (A read-only file's
   *  editor is set non-editable by the driver, so execCommand from the
   *  toolbar no-ops — the banner is the cue, no per-control disable needed.) */
  setBanner(text: string | null): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

export function buildPageView(chrome: WindowChrome, opts: PageViewOpts): PageViewHandle {
  const activeCmds = signal<ReadonlySet<string>>(new Set());
  const bannerHidden = signal(true);

  // A format/command icon button whose active state tracks queryCommandState.
  // mousedown→preventDefault keeps the editor's selection alive when the button
  // is clicked (otherwise the click collapses it before execCommand runs).
  const cmdButton = ([cmd, glyph, tip]: [string, string, string]) =>
    new ToolButton()
      .icon(glyph)
      .tooltip(tip)
      .on("mousedown", (e) => e.preventDefault())
      .selected(
        computed(() => activeCmds.get().has(cmd)),
        (s) => s.bg(accent(0.22)),
      )
      .onClick(() => opts.onCmd(cmd));

  const plainButton = (glyph: string, tip: string, fn: () => void) =>
    new ToolButton().icon(glyph).tooltip(tip).onClick(fn);

  const blockSel = new Select(BLOCK_OPTS).value("P").onChange((v) => opts.onBlockStyle(v));
  const fontSel = new Select(FONT_OPTS)
    .value("Times New Roman")
    .onChange((v) => opts.onFontFamily(v));
  const sizeSel = new Select(SIZE_OPTS).value("3").onChange((v) => opts.onFontSize(v));

  // Color-picker slot — the driver mounts `<input type=color>` here.
  const colorHost = new Box().w(30).h(22);

  const toolbar1 = new Toolbar()
    .flexWrap("wrap")
    .child(blockSel)
    .child(fontSel)
    .child(sizeSel)
    .child(new ToolbarSeparator())
    .children(FORMAT_CMDS.map(cmdButton))
    .child(new ToolbarSeparator())
    .child(colorHost);

  const toolbar2 = new Toolbar()
    .flexWrap("wrap")
    .children(PARA_CMDS.map(cmdButton))
    .child(new ToolbarSeparator())
    .children(LIST_CMDS.map(cmdButton))
    .child(new ToolbarSeparator())
    .child(plainButton("link", "Insert / edit link", () => opts.onLink()))
    .child(plainButton("sparkles", "Insert FancyText", () => opts.onFancyText()))
    .child(plainButton("image", "Insert Clipart", () => opts.onClipart()))
    .child(new ToolbarSeparator())
    .child(plainButton("undo", "Undo", () => opts.onCmd("undo")))
    .child(plainButton("redo", "Redo", () => opts.onCmd("redo")))
    .child(new Spacer())
    .child(plainButton("search", "Find & replace (Ctrl/⌘+F)", () => opts.onFind()))
    .child(plainButton("printer", "Print (Ctrl/⌘+P)", () => opts.onPrint()));

  const banner = new Label()
    .cls("write-banner") // functional hook: the driver's print sheet hides it
    .text("Read only — this file lives on another machine.")
    .padX(10)
    .padY(4)
    .size(12)
    .bg(accent(0.08))
    .borderBottom(accent(0.3))
    .bindHidden(bannerHidden);

  // The editor host: `.write-editor` + find panel + float popover live inside
  // (built by the driver). grow so it fills; the driver's sheet styles it.
  const editorHost = new Box().grow().flexCol().minH(0);

  const statusWords = new Label().text("0 words").color(fg(0.85));
  const statusChars = new Label().text("0 chars").color(fg(0.85));
  const statusRead = new Label().text("0 min").color(fg(0.85));
  const statusPath = new Label().text("").color(fg(0.55)).clip();
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const counts = new Box().flexRow().gap(12).children([statusWords, statusChars, statusRead]);
  // Classic layout: counts left, path pushed to the right (space-between).
  const statusbar = new StatusBar()
    .gap(12)
    .children([counts, new Spacer(), statusPath, shareStatus]);

  const root = new Window(chrome)
    .flexCol()
    .fill()
    .bg("var(--bg-window)")
    .color(fg())
    .children([toolbar1, toolbar2, banner, editorHost, statusbar]);

  return {
    root,
    withEditorHost: (fn) => editorHost.hostEl(fn),
    withColorHost: (fn) => colorHost.hostEl(fn),
    setActiveCmds: (active) => activeCmds.set(active),
    setBlockStyle: (value) => blockSel.value(value),
    setStatus: (status) => {
      statusWords.text(status.words + (status.words === 1 ? " word" : " words"));
      statusChars.text(status.chars + (status.chars === 1 ? " char" : " chars"));
      statusRead.text(status.readTime);
      statusPath.text(status.path);
    },
    setBanner: (text) => {
      if (text) {
        banner.text(text);
        bannerHidden.set(false);
      } else {
        bannerHidden.set(true);
      }
    },
    setShareStatus: (info: ShareStatusInfo) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
