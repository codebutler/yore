// Paint body view — the toolkit chrome for ONE paint window: the left toolbox
// (8-tool grid + 4 size pips), the fg/bg swatch stack + 28-color palette, and
// the yore-statusbar (tool name, coords, collab share-status chip). The center
// canvas-wrap is an empty host `Box` handed to paint-window.ts (the DOM driver)
// via `.hostEl()`, which builds the base/preview/cursor canvases + resize
// handles into it. Everything else about a paint window (drawing, undo, file
// load/save, collab, peer windows, followById) is lifecycle in index.ts over
// the driver. Zero app CSS: fluent styles + token colors only (dark mode flips
// for free); the Win95 bevels are inset box-shadows off the accent token, same
// values the old style.css used.

import type { HostEl } from "../../../sdk/platform/dom.ts";
import {
  Window,
  Box,
  Label,
  Glyph,
  StatusBar,
  Spacer,
  ShareStatus,
  signal,
  computed,
  accent,
  fg,
  bgButton,
  bgWindow,
  type ShareStatusInfo,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { PALETTE } from "./palette.ts";
import { TOOLS, SIZES, toolLabel } from "./paint-model.ts";

export interface PaintViewOpts {
  onToolPick: (tool: string) => void;
  onSizePick: (size: number) => void;
  /** A palette swatch was pressed. `secondary` = right button → sets bg. */
  onColorPick: (hex: string, secondary: boolean) => void;
  onSwapColors: () => void;
  onShareStatusClick: () => void;
}

export interface PaintViewHandle {
  root: Window;
  /** Hand the canvas-wrap host element to the driver (paint-window.ts). */
  withCanvasHost(fn: (el: HostEl) => void): void;
  setActiveTool(tool: string): void;
  setActiveSize(size: number): void;
  setFg(hex: string): void;
  setBg(hex: string): void;
  setStatus(text: string): void;
  setCoords(text: string): void;
  setShareStatus(info: ShareStatusInfo): void;
  clearShareStatus(): void;
}

// Win95 faux-3D bevel — top-left highlight, bottom-right shadow. The active
// tool keeps the bevel and washes accent over it (box-shadow isn't a
// hover/selected refinement key, so the pressed-in inversion drops — the bg
// wash is the dominant active cue anyway).
const BEVEL = `inset 1px 1px 0 ${accent(0.05)}, inset -1px -1px 0 ${accent(0.3)}`;

export function buildPaintView(chrome: WindowChrome, opts: PaintViewOpts): PaintViewHandle {
  const activeTool = signal("pencil");
  const activeSize = signal(1);
  const fgColor = signal("#000000");
  const bgColor = signal("#ffffff");
  const statusText = signal(toolLabel("pencil"));
  const coordsText = signal("");

  // ── Toolbox: 2-col tool grid + size pips ────────────────────────────────
  const toolGrid = new Box()
    .gridCols("repeat(2, 1fr)")
    .gap(2)
    .children(
      TOOLS.map((t) =>
        new Box()
          .w(32)
          .h(32)
          .flexRow()
          .items("center")
          .justify("center")
          .bg(bgButton())
          .border(accent(0.4))
          .shadow(BEVEL)
          .color(fg(0.85))
          .cursor("pointer")
          .tooltip(t.label)
          .child(new Glyph(t.glyph).w(22).h(22))
          .hover((s) => s.bg(accent(0.1)))
          .selected(
            computed(() => activeTool.get() === t.id),
            (s) => s.bg(accent(0.22)),
          )
          .onClick(() => opts.onToolPick(t.id)),
      ),
    );

  const sizePips = new Box()
    .flexCol()
    .gap(2)
    .borderTop(accent(0.18))
    .padT(4)
    .children(
      SIZES.map((sz) =>
        new Box()
          .h(18)
          .flexRow()
          .items("center")
          .justify("center")
          .bg(bgWindow())
          .border(accent(0.4))
          .cursor("pointer")
          .tooltip(sz.label)
          .child(new Box().w("80%").h(sz.bar).bg(fg(0.85)).rounded(1))
          .hover((s) => s.bg(accent(0.08)))
          .selected(
            computed(() => activeSize.get() === sz.size),
            (s) => s.bg(accent(0.22)),
          )
          .onClick(() => opts.onSizePick(sz.size)),
      ),
    );

  const toolbox = new Box()
    .w(76)
    .flexCol()
    .gap(6)
    .border(accent(0.4))
    .bg(bgButton())
    .p(4)
    .children([toolGrid, sizePips]);

  // ── Canvas host (driver-owned) — the sunken Win95 client area ───────────
  const canvasHost = new Box()
    .grow()
    .minW(0)
    .relative()
    .scroll()
    .borderTop(accent(0.55))
    .borderLeft(accent(0.55))
    .borderRight(accent(0.15))
    .borderBottom(accent(0.15))
    .shadow(`inset 1px 1px 0 ${accent(0.25)}`)
    .bg(bgWindow());

  // ── Palette row: fg/bg swatch stack + 28-color grid ─────────────────────
  const swatchStyle = (b: Box) =>
    b
      .absolute()
      .w(16)
      .h(16)
      .border("rgb(0 0 0 / 0.6)")
      .shadow("inset 1px 1px 0 rgb(255 255 255 / 0.25)");
  const bgSwatch = swatchStyle(new Box()).right(0).bottom(0).bindStyle("background", bgColor);
  const fgSwatch = swatchStyle(new Box()).left(0).top(0).z(1).bindStyle("background", fgColor);
  const currentSwatch = new Box()
    .relative()
    .w(26)
    .h(26)
    .cursor("pointer")
    .tooltip("Swap colors")
    .children([bgSwatch, fgSwatch])
    .onClick(() => opts.onSwapColors());

  const paletteRow = (colors: string[]) =>
    new Box()
      .flexRow()
      .gap(2)
      .children(
        colors.map((color) =>
          new Box()
            .w(14)
            .h(14)
            .bg(color)
            .border("rgb(0 0 0 / 0.55)")
            .cursor("pointer")
            .on("contextmenu", (e) => e.preventDefault())
            .on("mousedown", (e) => {
              e.preventDefault();
              opts.onColorPick(color, (e as { button?: number }).button === 2);
            }),
        ),
      );

  const palette = new Box()
    .flexCol()
    .gap(2)
    .children([paletteRow(PALETTE.map((p) => p[0])), paletteRow(PALETTE.map((p) => p[1]))]);

  const paletteBand = new Box()
    .flexRow()
    .items("center")
    .gap(8)
    .border(accent(0.4))
    .bg(bgButton())
    .padX(6)
    .padY(4)
    .minH(36)
    .children([currentSwatch, palette]);

  const rightCol = new Box().flexCol().grow().minW(0).gap(6).children([canvasHost, paletteBand]);

  const workspace = new Box()
    .flexRow()
    .items("stretch")
    .grow()
    .minH(0)
    .gap(6)
    .p(8)
    .children([toolbox, rightCol]);

  // ── Statusbar ───────────────────────────────────────────────────────────
  const statusLabel = new Label().minW(60).color(fg(0.85)).bindText(statusText);
  const coordsLabel = new Label().minW(70).color(fg(0.55)).tabularNums().bindText(coordsText);
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const statusbar = new StatusBar()
    .gap(10)
    .children([statusLabel, coordsLabel, new Spacer(), shareStatus]);

  const root = new Window(chrome).flexCol().fill().bg(bgWindow()).children([workspace, statusbar]);

  return {
    root,
    withCanvasHost: (fn) => canvasHost.hostEl(fn),
    setActiveTool: (tool) => {
      activeTool.set(tool);
      statusText.set(toolLabel(tool));
    },
    setActiveSize: (size) => activeSize.set(size),
    setFg: (hex) => fgColor.set(hex),
    setBg: (hex) => bgColor.set(hex),
    setStatus: (text) => statusText.set(text),
    setCoords: (text) => coordsText.set(text),
    setShareStatus: (info: ShareStatusInfo) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}
