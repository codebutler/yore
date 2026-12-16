// Page body view — the toolkit window for ONE page window: the window's
// commands (Format, Insert, Edit, File, Share) with their title list, the
// toolbar slot (block/font/size selects + format commands + the color swatch,
// all offered to Customize Toolbar…), a second row of paragraph/list/insert
// buttons in the content, the read-only banner, the editor host, and the
// yore-statusbar (word/char/reading-time counts, path, collab chip). The
// editing surface itself —
// formatting, selection, sanitize, paste, links, embeds, find highlighting —
// is a retained `RichTextEditor`; its native implementation is created and
// owned by the renderer. The color swatch is the retained color input.
//
// The editor host also hosts two program-owned regions the driver mounts into:
// the find panel (above the editor) and the float popover (absolutely
// positioned over it). Both are toolkit widgets built by find.ts / float.ts.

import {
  Box,
  Color,
  ColorPicker,
  Toolbar,
  ToolbarItem,
  ToolbarSeparator,
  Spacer,
  Select,
  StatusBar,
  ShareStatus,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  RichTextEditor,
  type RichTextFormatCommand,
  type ShareStatusInfo,
  type Widget,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import { mountView, type MountedView, type ViewCx } from "../../sdk/gui/view.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";

// execCommand commands: [format command, command id, label, glyph, chord].
// The editor's active-state query drives each toggle's checked state. Bold,
// Italic and Underline carry their chords (the retained editor has no key
// binding of its own for them, so the window's command is the one that runs).
type FormatSpec = [RichTextFormatCommand, string, string, string, string | null];
const FORMAT_CMDS: FormatSpec[] = [
  ["bold", "page.bold", "Bold", "bold-solid", "mod+b"],
  ["italic", "page.italic", "Italic", "italics-solid", "mod+i"],
  ["underline", "page.underline", "Underline", "underline-solid", "mod+u"],
  ["strikeThrough", "page.strike", "Strikethrough", "strike-solid", null],
  ["subscript", "page.subscript", "Subscript", "chevron-down", null],
  ["superscript", "page.superscript", "Superscript", "chevron-up", null],
];
const PARA_CMDS: FormatSpec[] = [
  ["justifyLeft", "page.align-left", "Align Left", "text-align-left", null],
  ["justifyCenter", "page.align-center", "Align Center", "text-align-center", null],
  ["justifyRight", "page.align-right", "Align Right", "text-align-right", null],
];
const LIST_CMDS: FormatSpec[] = [
  ["insertUnorderedList", "page.bullet-list", "Bulleted List", "bulletlist", null],
  ["insertOrderedList", "page.numbered-list", "Numbered List", "numbered-list", null],
];
// Indent changes the paragraph but is not a state the caret is "in": a plain
// command, never a toggle.
const INDENT_CMDS: FormatSpec[] = [
  ["outdent", "page.outdent", "Decrease Indent", "outdent", null],
  ["indent", "page.indent", "Increase Indent", "indent", null],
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
  onCmd: (cmd: RichTextFormatCommand) => void;
  onBlockStyle: (value: string) => void;
  onFontFamily: (value: string) => void;
  onFontSize: (value: string) => void;
  onLink: () => void;
  onFancyText: () => void;
  onClipart: () => void;
  onFind: () => void;
  onReplace: () => void;
  onPrint: () => void;
  /** Starts or stops sharing the document. */
  onShare: (() => void) | (() => Promise<void> | undefined);
  /** Whether this window may start a share (a joining peer's cannot). */
  canShare: boolean;
  onColor: (color: Color) => void;
  /** Fires as the picker opens, so the driver can save the editor selection
   *  that focus moving into the popover would otherwise collapse. */
  onColorOpen: () => void;
  onShareStatusClick: (() => void) | (() => Promise<void> | undefined);
}

export interface PageStatus {
  words: number;
  chars: number;
  readTime: string;
  path: string;
}

export interface PageViewHandle {
  root: Window;
  editor: RichTextEditor;
  /** Positioning origin for the retained editor and float popover. */
  editorHost: Box;
  /** Park the find panel above the editor (once — find.ts builds it lazily). */
  mountFind(panel: Widget): void;
  /** Park the float popover in the editor host's absolute layer. */
  mountFloat(popover: Widget): void;
  /** Reflect the caret's active execCommand states (bold/italic/…). */
  setActiveCmds(active: ReadonlySet<string>): void;
  /** Whether the document is being shared (the YoreLink command's label). */
  setSharing(on: boolean): void;
  /** Whether the document may be edited. The one place editability is set: it
   *  makes the editor read-only and disables the commands that change the page
   *  (Bold, Insert Link…), so every menu and button that shows them follows. */
  setEditable(on: boolean): void;
  /** Reflect the caret's current block style in the block Select. */
  setBlockStyle(value: string): void;
  setStatus(status: PageStatus): void;
  /** null hides the read-only banner; a string shows it. (The banner is the
   *  cue; the commands that change the page are disabled by `setEditable`.) */
  setBanner(text: string | null): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

function pageView(cx: ViewCx, opts: PageViewOpts): PageViewHandle {
  const activeCmds = signal<ReadonlySet<string>>(new Set());
  const bannerHidden = signal(true);

  const sharing = signal(false);
  const editable = signal(true);

  // ── Commands ────────────────────────────────────────────────────────────
  // Every former toolbar button and titlebar row is a command: the palette
  // lists them, the toolbar slot and row 2 show them as buttons. A format
  // command is a toggle checked from the caret's active execCommand states.
  const formatCommand = ([cmd, id, label, glyph, chord]: FormatSpec, toggle: boolean) => {
    const command = new Command(id, label)
      .icon(glyph)
      .group("Format")
      .bindEnabled(editable)
      .onRun(() => {
        opts.onCmd(cmd);
      });
    if (toggle) command.bindChecked(computed(() => activeCmds.get().has(cmd)));
    if (chord) command.shortcut(chord);
    return command;
  };
  const formatCommands = [
    ...FORMAT_CMDS.map((spec) => formatCommand(spec, true)),
    ...PARA_CMDS.map((spec) => formatCommand(spec, true)),
    ...LIST_CMDS.map((spec) => formatCommand(spec, true)),
    ...INDENT_CMDS.map((spec) => formatCommand(spec, false)),
  ];
  const linkCommand = new Command("page.link", "Insert Link…")
    .icon("link")
    .group("Insert")
    .bindEnabled(editable)
    .onRun(() => {
      opts.onLink();
    });
  const fancyTextCommand = new Command("page.fancy-text", "Insert FancyText…")
    .icon("sparkles")
    .group("Insert")
    .bindEnabled(editable)
    .onRun(() => {
      opts.onFancyText();
    });
  const clipartCommand = new Command("page.clipart", "Insert Clipart…")
    .icon("image")
    .group("Insert")
    .bindEnabled(editable)
    .onRun(() => {
      opts.onClipart();
    });
  const findCommand = new Command("page.find", "Find…")
    .icon("search")
    .group("Edit")
    .shortcut("mod+f")
    .onRun(() => {
      opts.onFind();
    });
  const replaceCommand = new Command("page.replace", "Replace…")
    .group("Edit")
    .shortcut("mod+h")
    .onRun(() => {
      opts.onReplace();
    });
  const printCommand = new Command("page.print", "Print…")
    .icon("printer")
    .group("File")
    .shortcut("mod+p")
    .onRun(() => {
      opts.onPrint();
    });
  // A joining peer's window has no YoreLink command: it leaves by closing.
  const shareCommand = opts.canShare
    ? new Command("page.share", "YoreLink…")
        .icon("handshake")
        .group("Share")
        .onRun(() => opts.onShare())
    : null;
  if (shareCommand)
    effect(() => void shareCommand.label(sharing.get() ? "Stop YoreLink" : "YoreLink…"));
  for (const command of [
    ...formatCommands,
    linkCommand,
    fancyTextCommand,
    clipartCommand,
    findCommand,
    replaceCommand,
    printCommand,
    ...(shareCommand ? [shareCommand] : []),
  ])
    cx.window.addCommand(command);
  // The rows the titlebar menu appended, in the order it showed them.
  cx.window.titleCommands(
    shareCommand ? ["page.print", "separator", "page.share"] : ["page.print"],
  );

  const blockSel = new Select(BLOCK_OPTS)
    .minW(88)
    .value("P")
    .onChange((v) => {
      opts.onBlockStyle(v);
    });
  const fontSel = new Select(FONT_OPTS)
    .minW(100)
    .value("Times New Roman")
    .onChange((v) => {
      opts.onFontFamily(v);
    });
  const sizeSel = new Select(SIZE_OPTS)
    .minW(52)
    .value("3")
    .onChange((v) => {
      opts.onFontSize(v);
    });

  // Color swatch — the toolkit's `ColorPicker`, at the metrics the native
  // `<input type=color>` it replaced painted. Only a COMMIT reaches the
  // document: `foreColor` goes through `execCommand`, so previewing every
  // hovered swatch would pile that many entries into the editor's own undo
  // stack for a colour the user may never choose.
  const colorInput = new ColorPicker(Color.hex("#000000"))
    .w(30)
    .h(22)
    .tooltip("Color")
    .onOpen(() => {
      opts.onColorOpen();
    })
    .onChange((change) => {
      if (change.phase === "commit") opts.onColor(change.value);
    });

  // The slot: the selects and the swatch are toolbar items (widgets, not
  // commands); the rest of the first row is the Format commands.
  const win = cx.window;
  win
    .addToolbarItem(new ToolbarItem("page.block-style", "Block Style").content(blockSel))
    .addToolbarItem(new ToolbarItem("page.font", "Font").content(fontSel))
    .addToolbarItem(new ToolbarItem("page.font-size", "Font Size").content(sizeSel))
    .addToolbarItem(new ToolbarItem("page.color", "Color").content(colorInput));
  win.toolbar(
    [
      "page.block-style",
      "page.font",
      "page.font-size",
      "separator",
      "page.bold",
      "page.italic",
      "page.underline",
      "page.strike",
      "page.subscript",
      "page.superscript",
      "separator",
      "page.color",
    ],
    { id: "main" },
  );

  // Row 2 stays in the content: paragraph, lists and indent, insert, find.
  // Undo/Redo, History and Print are not buttons (gui-apps.md's toolbar rule):
  // they live in the title palette and on their keys.
  const button = (id: string) => {
    const command = win.command(id);
    if (!command) throw new Error(`Missing Page toolbar command: ${id}`);
    return command.toolButton();
  };
  const toolbar2 = new Toolbar()
    .flexWrap("wrap")
    .children(PARA_CMDS.map(([, id]) => button(id)))
    .child(new ToolbarSeparator())
    .children([...LIST_CMDS, ...INDENT_CMDS].map(([, id]) => button(id)))
    .child(new ToolbarSeparator())
    .child(button("page.link"))
    .child(button("page.fancy-text"))
    .child(button("page.clipart"))
    .child(new Spacer())
    .child(button("page.find"));

  const banner = new Text()
    .statusRegion()
    .text("Read only — this file lives on another machine.")
    .padX(10)
    .padY(4)
    .size(12)
    .background(accent(0.08))
    .borderBottom(accent(0.3))
    .bindHidden(bannerHidden);

  // The editor host: find panel, retained editor, and absolute float layer.
  const findSlot = new Box();
  const floatLayer = new Box();
  const editor = new RichTextEditor("word-processor").grow().minH(0);
  const editorHost = new Box()
    .grow()
    .flexCol()
    .minH(0)
    .relative()
    .child(findSlot)
    .child(editor)
    .child(floatLayer);

  const statusWords = new Text().text("0 words").foreground(fg(0.85));
  const statusChars = new Text().text("0 chars").foreground(fg(0.85));
  const statusRead = new Text().text("0 min").foreground(fg(0.85));
  const statusPath = new Text().text("").foreground(fg(0.55)).clip();
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const counts = new Box().flexRow().gap(12).children([statusWords, statusChars, statusRead]);
  // Classic layout: counts left, path pushed to the right (space-between).
  const statusbar = new StatusBar()
    .gap(12)
    .children([counts, new Spacer(), statusPath, shareStatus]);

  const root = cx.window;
  root
    .flexCol()
    .fill()
    .background(bgWindow())
    .foreground(fg())
    .children([toolbar2, banner, editorHost, statusbar]);

  return {
    root,
    editor,
    editorHost,
    mountFind: (panel) => findSlot.child(panel),
    mountFloat: (popover) => floatLayer.child(popover),
    setActiveCmds: (active) => {
      activeCmds.set(active);
    },
    setSharing: (on) => {
      sharing.set(on);
    },
    setEditable: (on) => {
      editor.setEditable(on);
      editable.set(on);
    },
    setBlockStyle: (value) => blockSel.value(value),
    setStatus: (status) => {
      statusWords.text(String(status.words) + (status.words === 1 ? " word" : " words"));
      statusChars.text(String(status.chars) + (status.chars === 1 ? " char" : " chars"));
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

export function buildPageView(window: Window, opts: PageViewOpts): MountedView<PageViewHandle> {
  return mountView(window, (cx) => pageView(cx, opts));
}
