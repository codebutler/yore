// Sheet body view — the toolkit window for ONE sheet window: the window's
// commands (Format, Structure, Insert, Share) with their title list, the
// toolbar slot (cell-ref readout + bold/italic + align + number formats + the
// row/column insert-delete cluster + FancyText/Clipart, all offered to
// Customize Toolbar…), the read-only banner, the formula bar (an `fx` label +
// `Input`), the Sheet widget, and the yore-statusbar (summary + path + collab
// chip). Cell/selection/edit/fill/resize/image logic lives in the Sheet widget
// and the application policy driver.
// Zero app CSS in the view: fluent widget styles only.

import {
  Input,
  Sheet,
  ToolbarItem,
  Spacer,
  StatusBar,
  ShareStatus,
  signal,
  computed,
  effect,
  accentColor,
  foregroundColor,
  transparentColor as transparent,
  windowColor as bgWindow,
  type ShareStatusInfo,
  type Window,
  Box,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { STRUCTURE_COMMANDS, type SheetAxis, type SheetStructureKind } from "./structure.ts";

// Style/format commands: [id, dispatch key, label, glyph]. `key` is both the
// dispatch command (→ opts.onCmd) and the active-state key the driver reflects
// via setActiveButtons.
const STYLE_CMDS: Array<[string, string, string, string]> = [
  ["sheet.bold", "bold", "Bold", "bold-solid"],
  ["sheet.italic", "italic", "Italic", "italics-solid"],
];
const ALIGN_CMDS: Array<[string, string, string, string]> = [
  ["sheet.align-left", "alignLeft", "Align Left", "text-align-left"],
  ["sheet.align-center", "alignCenter", "Align Center", "text-align-center"],
  ["sheet.align-right", "alignRight", "Align Right", "text-align-right"],
];
// Number formats: dispatch → opts.onFmt(fmt); active key is `fmt:<fmt>`.
const FMT_CMDS: Array<[string, string, string, string]> = [
  ["sheet.format-number", "number", "Number", "hash"],
  ["sheet.format-currency", "currency", "Currency", "dollar"],
  ["sheet.format-percent", "percent", "Percent", "percent"],
];

export interface SheetViewOpts {
  /** A style toggle: bold/italic/alignLeft/alignCenter/alignRight. */
  onCmd: (cmd: string) => void;
  /** A number format toggle: number/currency/percent. */
  onFmt: (fmt: string) => void;
  /** Insert or delete rows/columns at the selection. */
  onStructure: (axis: SheetAxis, kind: SheetStructureKind) => void;
  onClipart: () => void;
  onFancyText: () => void;
  /** Starts or stops sharing the document. */
  onShare: (() => void) | (() => Promise<void> | undefined);
  /** Whether this window may start a share (a joining peer's cannot). */
  canShare: boolean;
  onShareStatusClick: (() => void) | (() => Promise<void> | undefined);
}

export interface SheetViewHandle {
  root: Window;
  sheet: Sheet;
  formula: Input;
  /** The active cell's A1 ref, shown in the cell-ref readout. */
  setCellRef(ref: string): void;
  /** Reflect the active cell's toggled styles/format (ids: cmd names +
   *  `fmt:<fmt>`) as checked commands. */
  setActiveButtons(ids: ReadonlySet<string>): void;
  setStatus(summary: string, path: string): void;
  /** null hides the read-only banner; a string shows it. */
  setBanner(text: string | null): void;
  /** Whether the document may be edited: read-only disables every command
   *  that changes it (YoreLink stays available). */
  setEditable(on: boolean): void;
  /** Whether the document is being shared (the YoreLink command's label). */
  setSharing(on: boolean): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
  /** Releases the view's reactive subscriptions. */
}

function sheetView(window: Window, opts: SheetViewOpts): SheetViewHandle {
  const activeButtons = signal<ReadonlySet<string>>(new Set());
  const bannerHidden = signal(true);
  const editable = signal(true);
  const sharing = signal(false);

  // ── Commands ────────────────────────────────────────────────────────────
  // Every former toolbar button and the titlebar's YoreLink row is a command.
  // All but YoreLink change the document, so they follow `editable`. A style
  // or format command is a toggle checked from the active cell.
  const editing = (command: Command): Command => command.bindEnabled(editable);
  const toggle = (
    [id, , label, glyph]: [string, string, string, string],
    run: () => void,
    checkedKey: string,
  ) =>
    editing(
      new Command(id, label)
        .icon(glyph)
        .group("Format")
        .bindChecked(computed(() => activeButtons.get().has(checkedKey)))
        .onRun(run),
    );
  const commands: Command[] = [
    ...STYLE_CMDS.map((spec) =>
      toggle(
        spec,
        () => {
          opts.onCmd(spec[1]);
        },
        spec[1],
      ),
    ),
    ...ALIGN_CMDS.map((spec) =>
      toggle(
        spec,
        () => {
          opts.onCmd(spec[1]);
        },
        spec[1],
      ),
    ),
    ...FMT_CMDS.map((spec) =>
      toggle(
        spec,
        () => {
          opts.onFmt(spec[1]);
        },
        "fmt:" + spec[1],
      ),
    ),
    ...STRUCTURE_COMMANDS.map(({ id, label, icon, chord, axis, kind }) =>
      editing(
        new Command(id, label)
          .icon(icon)
          .group("Structure")
          .shortcut(chord)
          .onRun(() => {
            opts.onStructure(axis, kind);
          }),
      ),
    ),
    editing(
      new Command("sheet.fancy-text", "Insert FancyText…")
        .icon("sparkles")
        .group("Insert")
        .onRun(() => {
          opts.onFancyText();
        }),
    ),
    editing(
      new Command("sheet.clipart", "Insert Clipart…")
        .icon("image")
        .group("Insert")
        .onRun(() => {
          opts.onClipart();
        }),
    ),
  ];
  // A joining peer's window has no YoreLink command: it leaves by closing.
  const shareCommand = opts.canShare
    ? new Command("sheet.share", "YoreLink…")
        .icon("handshake")
        .group("Share")
        .onRun(() => opts.onShare())
    : null;
  if (shareCommand)
    effect(() => void shareCommand.label(sharing.get() ? "Stop YoreLink" : "YoreLink…"));
  for (const command of [...commands, ...(shareCommand ? [shareCommand] : [])])
    window.addCommand(command);
  // The one row the titlebar menu appended.
  window.titleCommands(shareCommand ? ["sheet.share"] : []);

  // Cell-ref readout — the classic `.sheet-cellref` face. Flex centers the
  // line box; a fixed height alone leaves the glyphs sitting on the top edge.
  const cellRef = new Text()
    .text("A1")
    .minW(48)
    .padX(6)
    .h(22)
    .flexRow()
    .justify("center")
    .align("center")
    .lineHeight(1)
    .background(bgWindow())
    .border(accentColor(0.4))
    .size(14);

  // The slot: the readout is a toolbar item (a widget, not a command); the
  // rest is the commands above, in the old toolbar's order.
  window.addToolbarItem(new ToolbarItem("sheet.cell-ref", "Cell Reference").content(cellRef));
  window.toolbar(
    [
      "sheet.cell-ref",
      "separator",
      ...STYLE_CMDS.map(([id]) => id),
      "separator",
      ...ALIGN_CMDS.map(([id]) => id),
      "separator",
      ...FMT_CMDS.map(([id]) => id),
      "separator",
      ...STRUCTURE_COMMANDS.map(({ id }) => id),
      "separator",
      "sheet.fancy-text",
      "sheet.clipart",
    ],
    { id: "main" },
  );
  // History is not a toolbar button (gui-apps.md's toolbar rule): the title
  // palette opens it, like Undo/Redo.

  // Formula bar: an italic `fx` label + a text field. The driver
  // reads/writes only the field's semantic value, key, and read-only API.
  const mobile = isMobile();
  const formulaH = mobile ? 38 : 22;
  const fxLabel = new Text()
    .text("fx")
    .w(36)
    .flexRow()
    .justify("center")
    .align("center")
    .lineHeight(1)
    .size(mobile ? 14 : 12)
    .italic()
    .foreground(foregroundColor(0.7))
    .borderRight(accentColor(0.25))
    .background(accentColor(0.04));
  const formula = new Input({ bare: true })
    .growAuto()
    .minW(0)
    .h(formulaH)
    .lineHeight(`${String(formulaH)}px`)
    .border(transparent(), 0)
    .padX(mobile ? 8 : 6)
    .padY(0)
    .background(transparent())
    .foreground(foregroundColor())
    .size(mobile ? 14 : 12);
  const formulaBar = new Box()
    .flexRow()
    .items("stretch")
    .h(formulaH)
    .background(bgWindow())
    .borderBottom(accentColor(0.3))
    .children([fxLabel, formula]);

  const banner = new Text()
    .text("Read only — this file lives on another machine.")
    .padX(10)
    .padY(4)
    .size(12)
    .background(accentColor(0.08))
    .borderBottom(accentColor(0.3))
    .bindHidden(bannerHidden);

  // The Sheet widget owns the grid and its interaction surface.
  const sheet = new Sheet().grow().minW(0).minH(0);

  const statusSummary = new Text().text("").foreground(foregroundColor(0.85));
  const statusPath = new Text().text("").foreground(foregroundColor(0.55)).ellipsis();
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const statusbar = new StatusBar().gap(12).children([statusSummary, new Spacer(), statusPath]);
  statusbar.child(shareStatus);

  const root = window;
  root
    .flexCol()
    .fill()
    .background(bgWindow())
    .foreground(foregroundColor())
    .children([banner, formulaBar, sheet, statusbar]);
  return {
    root,
    sheet,
    formula,
    setCellRef: (ref) => cellRef.text(ref),
    setActiveButtons: (ids) => {
      activeButtons.set(ids);
    },
    setStatus: (summary, path) => {
      statusSummary.text(summary);
      statusPath.text(path);
    },
    setBanner: (text) => {
      if (text) {
        banner.text(text);
        bannerHidden.set(false);
      } else {
        bannerHidden.set(true);
      }
    },
    setEditable: (on) => {
      editable.set(on);
    },
    setSharing: (on) => {
      sharing.set(on);
    },
    setShareStatus: (info: ShareStatusInfo) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}

export function buildSheetView(window: Window, opts: SheetViewOpts): MountedView<SheetViewHandle> {
  return mountView(window, (cx) => sheetView(cx.window, opts));
}
