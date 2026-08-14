// Sheet body view — the toolkit chrome for ONE sheet window: the read-only
// banner, the format yore-toolbar (cell-ref readout + bold/italic + align + number
// formats + the inert row/col insert-delete cluster + FancyText/Clipart), the
// formula bar (an `fx` label + a driver-owned `<input>` in a host slot), the grid
// host, and the yore-statusbar (summary + path + collab chip). The `<table>` grid,
// the floating-image overlay, and ALL cell/selection/edit/fill/resize/formula
// logic live in sheet-window.ts (the DOM driver) behind the grid + formula host
// slots; the driver adopts the grid content sheet into the window's shadow root.
// Zero app CSS in the view: fluent widget styles only.

import {
  Window,
  Box,
  Label,
  Toolbar,
  ToolButton,
  ToolbarSeparator,
  Spacer,
  StatusBar,
  ShareStatus,
  signal,
  computed,
  accent,
  fg,
  type ShareStatusInfo,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import type { Host } from "../../../sdk/platform/dom.ts";

// Style/format buttons: [id, glyph, tooltip]. `id` is both the dispatch command
// (→ opts.onCmd) and the active-state key the driver reflects via setActiveButtons.
const STYLE_CMDS: Array<[string, string, string]> = [
  ["bold", "bold-solid", "Bold"],
  ["italic", "italics-solid", "Italic"],
];
const ALIGN_CMDS: Array<[string, string, string]> = [
  ["alignLeft", "text-align-left", "Align left"],
  ["alignCenter", "text-align-center", "Align center"],
  ["alignRight", "text-align-right", "Align right"],
];
// Number formats: dispatch → opts.onFmt(fmt); active key is `fmt:<fmt>`.
const FMT_CMDS: Array<[string, string, string]> = [
  ["number", "hash", "Number"],
  ["currency", "dollar", "Currency"],
  ["percent", "percent", "Percent"],
];
// The row/col insert-delete cluster is INERT in the classic app (the template
// renders the buttons but index.js never wired a handler) — ported as no-op
// buttons for visual fidelity, not as new behavior.
const INERT_CMDS: Array<[string, string]> = [
  ["add-row", "Insert row"],
  ["add-col", "Insert column"],
  ["delete-row", "Delete row"],
  ["delete-col", "Delete column"],
];

export interface SheetViewOpts {
  /** A style toggle: bold/italic/alignLeft/alignCenter/alignRight. */
  onCmd: (cmd: string) => void;
  /** A number format toggle: number/currency/percent. */
  onFmt: (fmt: string) => void;
  onClipart: () => void;
  onFancyText: () => void;
  onShareStatusClick: () => void;
}

export interface SheetViewHandle {
  root: Window;
  /** Hand the grid host to the driver (it builds the scroller + `<table>` +
   *  overlay inside and adopts the content sheet). */
  withGridHost(fn: (el: Host) => void): void;
  /** Hand the formula-bar slot to the driver (it owns the `<input>`). */
  withFormulaHost(fn: (el: Host) => void): void;
  /** The active cell's A1 ref, shown in the cell-ref readout. */
  setCellRef(ref: string): void;
  /** Reflect the active cell's toggled styles/format (ids: cmd names +
   *  `fmt:<fmt>`) as pressed toolbar buttons. */
  setActiveButtons(ids: ReadonlySet<string>): void;
  setStatus(summary: string, path: string): void;
  /** null hides the read-only banner; a string shows it. */
  setBanner(text: string | null): void;
  /** Enable/disable every toolbar button (read-only ⇒ disabled). */
  setEnabled(on: boolean): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

export function buildSheetView(chrome: WindowChrome, opts: SheetViewOpts): SheetViewHandle {
  const activeButtons = signal<ReadonlySet<string>>(new Set());
  const bannerHidden = signal(true);
  const buttons: ToolButton[] = [];

  // A toolbar toggle whose pressed state tracks the active cell's style/format.
  const toggleButton = (id: string, glyph: string, tip: string, fire: () => void) => {
    const b = new ToolButton()
      .icon(glyph)
      .tooltip(tip)
      // Match the classic `.sheet-btn[data-active]` highlight (base.css accent .12).
      .selected(
        computed(() => activeButtons.get().has(id)),
        (s) => s.bg(accent(0.12)),
      )
      .onClick(fire);
    buttons.push(b);
    return b;
  };
  const plainButton = (glyph: string, tip: string, fire: () => void) => {
    const b = new ToolButton().icon(glyph).tooltip(tip).onClick(fire);
    buttons.push(b);
    return b;
  };

  // Cell-ref readout — the classic `.sheet-cellref` face.
  const cellRef = new Label()
    .text("A1")
    .minW(48)
    .padX(6)
    .h(22)
    .align("center")
    .bg("var(--bg-window)")
    .border(accent(0.4))
    .size(14);

  const toolbar = new Toolbar()
    .flexWrap("wrap")
    .child(cellRef)
    .child(new ToolbarSeparator())
    .children(STYLE_CMDS.map(([id, g, t]) => toggleButton(id, g, t, () => opts.onCmd(id))))
    .child(new ToolbarSeparator())
    .children(ALIGN_CMDS.map(([id, g, t]) => toggleButton(id, g, t, () => opts.onCmd(id))))
    .child(new ToolbarSeparator())
    .children(FMT_CMDS.map(([id, g, t]) => toggleButton("fmt:" + id, g, t, () => opts.onFmt(id))))
    .child(new ToolbarSeparator())
    .children(INERT_CMDS.map(([g, t]) => plainButton(g, t, () => {})))
    .child(new ToolbarSeparator())
    .child(plainButton("sparkles", "Insert FancyText", () => opts.onFancyText()))
    .child(plainButton("image", "Insert Clipart", () => opts.onClipart()));

  // Formula bar: an italic `fx` label + a host box the driver fills with the
  // `<input>` (driver-owned so it can read .value / set .readOnly directly).
  const fxLabel = new Label()
    .text("fx")
    .w(36)
    .align("center")
    .size(12)
    .italic()
    .color(fg(0.7))
    .borderRight(accent(0.25))
    .bg(accent(0.04));
  const formulaHost = new Box().grow().minW(0).flexRow();
  const formulaBar = new Box()
    .flexRow()
    .items("stretch")
    .h(22)
    .bg("var(--bg-window)")
    .borderBottom(accent(0.3))
    .children([fxLabel, formulaHost]);

  const banner = new Label()
    .text("Read only — this file lives on another machine.")
    .padX(10)
    .padY(4)
    .size(12)
    .bg(accent(0.08))
    .borderBottom(accent(0.3))
    .bindHidden(bannerHidden);

  // The grid host: the driver builds the scroll region, `<table>`, and overlay
  // inside; its adopted content sheet sizes them.
  const gridHost = new Box().grow().relative().clip().minW(0).minH(0);

  const statusSummary = new Label().text("").color(fg(0.85));
  const statusPath = new Label().text("").color(fg(0.55)).ellipsis();
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const statusbar = new StatusBar()
    .gap(12)
    .children([statusSummary, new Spacer(), statusPath, shareStatus]);

  const root = new Window(chrome)
    .flexCol()
    .fill()
    .bg("var(--bg-window)")
    .color(fg())
    .children([banner, toolbar, formulaBar, gridHost, statusbar]);

  return {
    root,
    withGridHost: (fn) => gridHost.hostEl(fn),
    withFormulaHost: (fn) => formulaHost.hostEl(fn),
    setCellRef: (ref) => cellRef.text(ref),
    setActiveButtons: (ids) => activeButtons.set(ids),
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
    setEnabled: (on) => {
      for (const b of buttons) b.disabled(!on);
    },
    setShareStatus: (info: ShareStatusInfo) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
