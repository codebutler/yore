// Paint body view — the toolkit chrome for ONE paint window: the left toolbox
// (8-tool grid + 4 size pips), the fg/bg swatch stack + 28-color palette, and
// the yore-statusbar (tool name, coords, collab share-status chip). The center
// canvas-wrap is an empty `Box` owned by the view. paint-window.ts composes
// Canvas and Box widgets into it for the artwork, preview, cursors, and resize
// handles. Everything else about a paint window (drawing, undo, file
// load/save, collab, peer windows, followById) is lifecycle in index.ts over
// the driver. Zero app CSS: fluent styles + token colors only (dark mode flips
// for free); the Win95 bevels are inset box-shadows off the accent token, same
// values the old style.css used.

import {
  RWindow as Window,
  RBox as Box,
  Label,
  Icon,
  Span,
  StatusBar,
  Spacer,
  ShareStatus,
  signal,
  computed,
  rAccent as accent,
  rForeground as fg,
  rButton as bgButton,
  rWindow as bgWindow,
  rHex,
  rRgb,
  rForeground,
  type ShareStatusInfo,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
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
  canvasHost: Box;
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
const BEVEL = [
  { color: accent(0.05), offsetX: 1, offsetY: 1, blur: 0, spread: 0, inset: true },
  { color: accent(0.3), offsetX: -1, offsetY: -1, blur: 0, spread: 0, inset: true },
] as const;

function paintView(cx: ViewCx, opts: PaintViewOpts): PaintViewHandle {
  const activeTool = signal("pencil");
  const activeSize = signal(1);
  const fgColor = signal(rHex("#000000"));
  const bgColor = signal(rHex("#ffffff"));
  const statusText = signal(toolLabel("pencil"));
  const coordsText = signal("");

  // ── Toolbox: 2-col tool grid + size pips ────────────────────────────────
  const toolGrid = new Box()
    .gridCols(2)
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
          .shadows(BEVEL)
          .color(fg(0.85))
          .cursor("pointer")
          .tooltip(t.label)
          .child(
            new Span()
              .w(22)
              .h(22)
              .child(new Icon(t.glyph.replace(/^px-/, ""))),
          )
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
    .shadow(accent(0.25), 1, 1, 0, 0, true)
    .bg(bgWindow());

  // ── Palette row: fg/bg swatch stack + 28-color grid ─────────────────────
  const swatchStyle = (b: Box) =>
    b
      .absolute()
      .w(16)
      .h(16)
      .border(rRgb(0, 0, 0, 0.6))
      .shadow(rRgb(255, 255, 255, 0.25), 1, 1, 0, 0, true);
  const bgSwatch = swatchStyle(new Box()).right(0).bottom(0).bindBackground(bgColor);
  const fgSwatch = swatchStyle(new Box()).left(0).top(0).z(1).bindBackground(fgColor);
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
            .bg(rHex(color))
            .border(rRgb(0, 0, 0, 0.55))
            .cursor("pointer")
            .onRightClick(() => {})
            .onPointerPress((event) => {
              event.preventDefault();
              opts.onColorPick(color, event.button === 2);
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
  const statusLabel = new Label().minW(60).color(rForeground(0.85)).bindText(statusText);
  const coordsLabel = new Label()
    .minW(70)
    .color(rForeground(0.55))
    .tabularNums()
    .bindText(coordsText);
  const shareStatus = new ShareStatus().onClick(() => opts.onShareStatusClick());
  const statusbar = new StatusBar().gap(10).children([statusLabel, coordsLabel, new Spacer()]);
  statusbar.child(shareStatus);

  const root = new Window(cx.chrome)
    .flexCol()
    .fill()
    .bg(bgWindow())
    .children([workspace, statusbar]);

  return {
    root,
    canvasHost,
    setActiveTool: (tool) => {
      activeTool.set(tool);
      statusText.set(toolLabel(tool));
    },
    setActiveSize: (size) => activeSize.set(size),
    setFg: (hex) => fgColor.set(rHex(hex)),
    setBg: (hex) => bgColor.set(rHex(hex)),
    setStatus: (text) => statusText.set(text),
    setCoords: (text) => coordsText.set(text),
    setShareStatus: (info: ShareStatusInfo) => shareStatus.show(info),
    clearShareStatus: () => shareStatus.clear(),
  };
}

export function buildPaintView(chrome: WindowChrome, opts: PaintViewOpts): PaintViewHandle {
  return mountView(chrome, (cx) => paintView(cx, opts));
}
